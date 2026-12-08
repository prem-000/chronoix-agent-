import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import PrimitivesDevPage from '../src/app/dev/primitives/page';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Dialog,
  Skeleton,
  Tooltip,
} from '../src/components/ui';

describe('D0 Design Foundation', () => {
  it('defines all agreed neutral light color tokens, typography, and reduced-motion CSS', () => {
    const tokensCss = fs.readFileSync(
      path.resolve(__dirname, '../src/styles/tokens.css'),
      'utf8',
    );
    for (const expected of [
      '--bg-primary: #FFFFFF',
      '--bg-secondary: #F8FAFC',
      '--bg-sidebar: #F9FAFB',
      '--text-primary: #111827',
      '--text-secondary: #6B7280',
      '--border-default: #E5E7EB',
      '--color-primary: #2563EB',
      '--color-success: #16A34A',
      '--color-warning: #D97706',
      '--color-error: #DC2626',
      '--font-sans:',
      'prefers-reduced-motion: reduce',
    ]) {
      expect(tokensCss).toContain(expected);
    }
  });

  it('renders Button variants and disabled state', () => {
    const onClick = vi.fn();
    render(
      <div>
        <Button variant="primary">Primary</Button>
        <Button variant="secondary">Secondary</Button>
        <Button variant="destructive">Destructive</Button>
        <Button variant="primary" disabled onClick={onClick}>
          Disabled
        </Button>
      </div>,
    );

    expect(screen.getByText('Primary')).toHaveAttribute('data-variant', 'primary');
    expect(screen.getByText('Secondary')).toHaveAttribute('data-variant', 'secondary');
    expect(screen.getByText('Destructive')).toHaveAttribute('data-variant', 'destructive');

    const disabledBtn = screen.getByText('Disabled');
    expect(disabledBtn).toBeDisabled();
    fireEvent.click(disabledBtn);
    expect(onClick).not.toHaveBeenCalled();
  });

  it('renders all Badge status variants', () => {
    render(
      <div>
        <Badge variant="neutral">Neutral</Badge>
        <Badge variant="info">Info</Badge>
        <Badge variant="success">Success</Badge>
        <Badge variant="warning">Warning</Badge>
        <Badge variant="error">Error</Badge>
      </div>,
    );

    for (const v of ['neutral', 'info', 'success', 'warning', 'error']) {
      const label = v.charAt(0).toUpperCase() + v.slice(1);
      expect(screen.getByText(label)).toHaveAttribute('data-variant', v);
    }
  });

  it('renders Card with header, title, and content', () => {
    render(
      <Card>
        <CardHeader>
          <CardTitle>Workspace Card</CardTitle>
        </CardHeader>
        <CardContent>Card body</CardContent>
      </Card>,
    );
    expect(screen.getByText('Workspace Card')).toBeInTheDocument();
    expect(screen.getByText('Card body')).toBeInTheDocument();
  });

  it('handles Dialog open, focus, Escape key, and close button', () => {
    const onClose = vi.fn();
    render(
      <Dialog open={true} onClose={onClose} title="Test Modal" description="Modal desc">
        <p>Modal content</p>
      </Dialog>,
    );

    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveFocus();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByLabelText('Close dialog'));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('shows and hides Tooltip on pointer hover and keyboard focus/Escape', () => {
    render(
      <Tooltip content="Helpful hint">
        <Button>Trigger</Button>
      </Tooltip>,
    );

    const trigger = screen.getByText('Trigger');
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();

    fireEvent.mouseEnter(trigger);
    expect(screen.getByRole('tooltip')).toHaveTextContent('Helpful hint');

    fireEvent.mouseLeave(trigger);
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();

    fireEvent.focus(trigger);
    expect(screen.getByRole('tooltip')).toHaveTextContent('Helpful hint');

    fireEvent.keyDown(trigger, { key: 'Escape' });
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });

  it('renders Skeleton loading placeholder', () => {
    render(<Skeleton width="120px" height="16px" />);
    const skel = screen.getByRole('status', { name: 'Loading' });
    expect(skel).toHaveClass('chronix-skeleton');
  });

  it('renders /dev/primitives cleanly across responsive breakpoints', () => {
    const widths = [320, 375, 768, 1024, 1280, 1536];
    for (const width of widths) {
      Object.defineProperty(window, 'innerWidth', {
        writable: true,
        configurable: true,
        value: width,
      });
      window.dispatchEvent(new Event('resize'));
      const { unmount } = render(<PrimitivesDevPage />);
      expect(screen.getByText('D0 Design Primitives (Dev Only)')).toBeInTheDocument();
      unmount();
    }
  });
});
