import crypto from 'node:crypto';

export interface EncryptedPayload {
  ciphertextHex: string;
  ivHex: string;
  authTagHex: string;
  keyVersion: string;
}

export class KeyRing {
  private readonly keys = new Map<string, Buffer>();
  private activeVersion: string;

  constructor(initialKeys: Record<string, string>, activeVersion: string) {
    for (const [ver, secret] of Object.entries(initialKeys)) {
      this.keys.set(ver, crypto.createHash('sha256').update(secret).digest());
    }
    if (!this.keys.has(activeVersion)) {
      throw new Error(`Active key version "${activeVersion}" is not present in KeyRing`);
    }
    this.activeVersion = activeVersion;
  }

  getActiveVersion(): string {
    return this.activeVersion;
  }

  addKey(version: string, secret: string, setActive = false): void {
    this.keys.set(version, crypto.createHash('sha256').update(secret).digest());
    if (setActive) {
      this.activeVersion = version;
    }
  }

  encrypt(plaintext: string): EncryptedPayload {
    const key = this.keys.get(this.activeVersion);
    if (!key) {
      throw new Error(`Missing active encryption key: ${this.activeVersion}`);
    }
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const authTag = cipher.getAuthTag();

    return {
      ciphertextHex: encrypted.toString('hex'),
      ivHex: iv.toString('hex'),
      authTagHex: authTag.toString('hex'),
      keyVersion: this.activeVersion,
    };
  }

  decrypt(payload: EncryptedPayload): string {
    const key = this.keys.get(payload.keyVersion);
    if (!key) {
      throw new Error(`Unknown encryption key version: ${payload.keyVersion}`);
    }
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      key,
      Buffer.from(payload.ivHex, 'hex'),
    );
    decipher.setAuthTag(Buffer.from(payload.authTagHex, 'hex'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(payload.ciphertextHex, 'hex')),
      decipher.final(),
    ]);
    return decrypted.toString('utf8');
  }

  rotate(payload: EncryptedPayload): EncryptedPayload {
    const plaintext = this.decrypt(payload);
    return this.encrypt(plaintext);
  }
}
