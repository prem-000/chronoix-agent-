import type Database from 'better-sqlite3';
import type { ContractValidator } from '../../contracts/validator.js';
import type { ReadOnlyFsGateway } from '../../fs/readOnlyFsGateway.js';
import type { Diagram } from '../../types/contracts.js';
import { nowRuntimeTimestamp } from '../../utils/runtime.js';
import type { WorkspaceService } from '../../workspace/workspaceService.js';
import { exportDiagramToMermaid } from '../exporters/mermaidExporter.js';
import { exportDiagramToSvg } from '../exporters/svgExporter.js';
import { validateDiagramGraph } from '../graph/graphValidator.js';
import { computeElkLayout, type LayoutMode } from '../layout/elkLayout.js';

interface DiagramRow {
  diagram_id: string;
  conversation_id: string | null;
  workspace_id: string | null;
  diagram_type: string;
  source_tree_hash: string | null;
  report_id: string | null;
  renderer_preference: string;
  layout_mode: string;
  diagram_json: string;
  visual_positions_json: string;
  created_at: string;
  updated_at: string;
}

export interface PersistedDiagramResult {
  diagram: Diagram;
  stale: boolean;
  stale_reason?: string;
  visual_positions: Record<string, { x: number; y: number }>;
}

export class DiagramService {
  private readonly db: Database.Database;
  private readonly validator: ContractValidator;
  private readonly workspaces: WorkspaceService;
  private readonly fsGateway: ReadOnlyFsGateway;
  private readonly timezone: string;

  constructor(deps: {
    db: Database.Database;
    validator: ContractValidator;
    workspaces: WorkspaceService;
    fsGateway: ReadOnlyFsGateway;
    timezone?: string;
  }) {
    this.db = deps.db;
    this.validator = deps.validator;
    this.workspaces = deps.workspaces;
    this.fsGateway = deps.fsGateway;
    this.timezone = deps.timezone || 'UTC';
  }

  saveDiagram(diagram: Diagram): Diagram {
    const schemaCheck = this.validator.validate('diagram.schema.json', diagram);
    if (!schemaCheck.valid) {
      throw new Error(`Diagram schema validation failed: ${schemaCheck.errors.join('; ')}`);
    }
    const graphCheck = validateDiagramGraph(diagram);
    if (!graphCheck.valid) {
      throw new Error(`Diagram graph validation failed: ${graphCheck.errors.join('; ')}`);
    }

    const now = nowRuntimeTimestamp(this.timezone).utc;
    this.db
      .prepare(
        `INSERT INTO diagrams (
          diagram_id, conversation_id, workspace_id, diagram_type, source_tree_hash,
          report_id, renderer_preference, layout_mode, diagram_json, visual_positions_json,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '{}', ?, ?)
        ON CONFLICT(diagram_id) DO UPDATE SET
          diagram_json = excluded.diagram_json,
          renderer_preference = excluded.renderer_preference,
          layout_mode = excluded.layout_mode,
          updated_at = excluded.updated_at`,
      )
      .run(
        diagram.diagram_id,
        diagram.conversation_id ?? null,
        diagram.workspace_id ?? null,
        diagram.diagram_type,
        diagram.source_tree_hash ?? null,
        diagram.report_id ?? null,
        diagram.renderer_preference ?? 'react_flow',
        diagram.layout_mode ?? 'LR',
        JSON.stringify(diagram),
        diagram.created_at,
        now,
      );

    return diagram;
  }

  getDiagram(diagramId: string): PersistedDiagramResult | null {
    const row = this.db
      .prepare('SELECT * FROM diagrams WHERE diagram_id = ?')
      .get(diagramId) as DiagramRow | undefined;

    if (!row) return null;

    const diagram = JSON.parse(row.diagram_json) as Diagram;
    const visualPositions = JSON.parse(row.visual_positions_json) as Record<
      string,
      { x: number; y: number }
    >;

    let stale = false;
    let staleReason: string | undefined;

    if (row.workspace_id && row.source_tree_hash) {
      try {
        const ws = this.workspaces.getById(row.workspace_id);
        const currentHash = this.fsGateway.computeWorkspaceTreeHash(ws.canonical_root);
        if (currentHash !== row.source_tree_hash) {
          stale = true;
          staleReason = 'Workspace files have changed since this diagram was generated.';
        }
      } catch {
        stale = true;
        staleReason = 'Source workspace is no longer accessible or authorized.';
      }
    }

    return {
      diagram,
      stale,
      ...(staleReason ? { stale_reason: staleReason } : {}),
      visual_positions: visualPositions,
    };
  }

  updateVisualPositions(
    diagramId: string,
    input: {
      positions?: Record<string, { x: number; y: number }>;
      renderer_preference?: 'react_flow' | 'mermaid';
      layout_mode?: LayoutMode;
    },
  ): PersistedDiagramResult | null {
    const existing = this.getDiagram(diagramId);
    if (!existing) return null;

    const mergedPositions = {
      ...existing.visual_positions,
      ...(input.positions ?? {}),
    };

    const updatedDiagram: Diagram = {
      ...existing.diagram,
      ...(input.renderer_preference ? { renderer_preference: input.renderer_preference } : {}),
      ...(input.layout_mode ? { layout_mode: input.layout_mode } : {}),
    };

    const now = nowRuntimeTimestamp(this.timezone).utc;
    this.db
      .prepare(
        `UPDATE diagrams
         SET renderer_preference = ?, layout_mode = ?, diagram_json = ?, visual_positions_json = ?, updated_at = ?
         WHERE diagram_id = ?`,
      )
      .run(
        updatedDiagram.renderer_preference ?? 'react_flow',
        updatedDiagram.layout_mode ?? 'LR',
        JSON.stringify(updatedDiagram),
        JSON.stringify(mergedPositions),
        now,
        diagramId,
      );

    return this.getDiagram(diagramId);
  }

  async relayout(diagramId: string, mode: LayoutMode): Promise<PersistedDiagramResult | null> {
    const existing = this.getDiagram(diagramId);
    if (!existing) return null;

    const laidOut = await computeElkLayout(existing.diagram, mode);
    laidOut.mermaid_source = exportDiagramToMermaid(laidOut);
    this.saveDiagram(laidOut);
    return this.getDiagram(diagramId);
  }

  exportSvg(diagramId: string): string | null {
    const existing = this.getDiagram(diagramId);
    if (!existing) return null;
    // Apply persisted visual positions if present
    const diagramWithPositions: Diagram = {
      ...existing.diagram,
      nodes: existing.diagram.nodes.map((n) => {
        const pos = existing.visual_positions[n.id];
        return pos
          ? {
              ...n,
              layout: {
                ...(n.layout ?? { width: 210, height: 72 }),
                x: pos.x,
                y: pos.y,
              },
            }
          : n;
      }),
    };
    return exportDiagramToSvg(diagramWithPositions);
  }
}
