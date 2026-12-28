/**
 * Converts PuTTY .ppk private keys (v2 and v3) to OpenSSH format in memory.
 * ssh2 only reads v2 RSA/DSA itself, while current PuTTYgen writes v3 and often Ed25519.
 */
import { createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { argon2d, argon2i, argon2id } from '@noble/hashes/argon2.js'

export class PassphraseError extends Error {}

export const isPpk = (text: string) => /^PuTTY-User-Key-File-\d+:/.test(text)

const u32 = (n: number) => {
  const b = Buffer.alloc(4)
  b.writeUInt32BE(n)
  return b
}
const str = (data: Buffer | string) => {
  const b = Buffer.from(data as Buffer)
  return Buffer.concat([u32(b.length), b])
}

function reader(buf: Buffer) {
  let pos = 0
  return () => {
    if (pos + 4 > buf.length) throw new Error('The .ppk file is damaged')
    const len = buf.readUInt32BE(pos)
    if (pos + 4 + len > buf.length) throw new Error('The .ppk file is damaged')
    const out = buf.subarray(pos + 4, pos + 4 + len)
    pos += 4 + len
    return out
  }
}

export function ppkToOpenSsh(text: string, passphrase?: string): string {
  const lines = text.split(/\r\n|\r|\n/)
  const headers: Record<string, string> = {}
  const blobs: Record<string, Buffer> = {}
  for (let i = 0; i < lines.length; i++) {
    const m = /^([A-Za-z0-9-]+): ?(.*)$/.exec(lines[i]!)
    if (!m) continue
    const [, key, value] = m as unknown as [string, string, string]
    if (key.endsWith('-Lines')) {
      const count = Number(value)
      blobs[key] = Buffer.from(lines.slice(i + 1, i + 1 + count).join(''), 'base64')
      i += count
    } else headers[key] = value
  }

  const version = headers['PuTTY-User-Key-File-3'] ? 3 : headers['PuTTY-User-Key-File-2'] ? 2 : 0
  if (!version) throw new Error('This .ppk version is not supported. Re-save the key with a current PuTTYgen.')
  const type = headers[`PuTTY-User-Key-File-${version}`]!
  const encryption = headers.Encryption ?? 'none'
  const comment = headers.Comment ?? ''
  const pub = blobs['Public-Lines']
  let priv = blobs['Private-Lines']
  if (!pub || !priv) throw new Error('The .ppk file is damaged')
  const encrypted = encryption !== 'none'
  if (encrypted && encryption !== 'aes256-cbc') throw new Error(`Unsupported .ppk encryption: ${encryption}`)
  if (encrypted && !passphrase) throw new PassphraseError('This key needs a passphrase')

  let macKey: Buffer = Buffer.alloc(0)
  if (version === 3) {
    if (encrypted) {
      const kdf = { Argon2d: argon2d, Argon2i: argon2i, Argon2id: argon2id }[headers['Key-Derivation'] ?? '']
      if (!kdf) throw new Error('Unsupported .ppk key derivation')
      const m = Number(headers['Argon2-Memory'])
      if (!(m > 0 && m <= 1024 * 1024)) throw new Error('Unreasonable .ppk Argon2 memory setting')
      const derived = Buffer.from(
        kdf(Buffer.from(passphrase!, 'utf8'), Buffer.from(headers['Argon2-Salt'] ?? '', 'hex'), {
          m,
          t: Number(headers['Argon2-Passes']),
          p: Number(headers['Argon2-Parallelism']),
          dkLen: 80
        })
      )
      priv = aesDecrypt(priv, derived.subarray(0, 32), derived.subarray(32, 48))
      macKey = derived.subarray(48)
    }
  } else {
    const pass = Buffer.from(encrypted ? passphrase! : '', 'utf8')
    if (encrypted) {
      const part = (n: number) => createHash('sha1').update(u32(n)).update(pass).digest()
      priv = aesDecrypt(priv, Buffer.concat([part(0), part(1)]).subarray(0, 32), Buffer.alloc(16))
    }
    macKey = createHash('sha1').update('putty-private-key-file-mac-key').update(pass).digest()
  }

  const mac = createHmac(version === 3 ? 'sha256' : 'sha1', macKey)
    .update(Buffer.concat([str(type), str(encryption), str(comment), str(pub), str(priv)]))
    .digest()
  const expected = Buffer.from(headers['Private-MAC'] ?? '', 'hex')
  if (expected.length !== mac.length || !timingSafeEqual(mac, expected)) {
    if (encrypted) throw new PassphraseError('Wrong passphrase for this key')
    throw new Error('The .ppk file is damaged')
  }

  return wrapOpenSsh(pub, privateFields(type, pub, priv), comment)
}

function aesDecrypt(data: Buffer, key: Buffer, iv: Buffer): Buffer {
  const d = createDecipheriv('aes-256-cbc', key, iv).setAutoPadding(false)
  return Buffer.concat([d.update(data), d.final()])
}

function privateFields(type: string, pub: Buffer, priv: Buffer): Buffer {
  const p = reader(pub)
  const s = reader(priv)
  p() // algorithm name
  if (type === 'ssh-ed25519') {
    const point = p()
    const seed = s()
    return Buffer.concat([str(type), str(point), str(Buffer.concat([seed, point]))])
  }
  if (type === 'ssh-rsa') {
    const [e, n] = [p(), p()]
    const [d, p1, q, iqmp] = [s(), s(), s(), s()]
    return Buffer.concat([type, n, e, d, iqmp, p1, q].map(str))
  }
  if (type.startsWith('ecdsa-sha2-')) {
    const [curve, point] = [p(), p()]
    return Buffer.concat([type, curve, point, s()].map(str))
  }
  throw new Error(`Unsupported key type: ${type}`)
}

function wrapOpenSsh(pub: Buffer, fields: Buffer, comment: string): string {
  const check = randomBytes(4)
  let body = Buffer.concat([check, check, fields, str(comment)])
  const pad = (8 - (body.length % 8)) % 8
  body = Buffer.concat([body, Buffer.from(Array.from({ length: pad }, (_, i) => i + 1))])
  const all = Buffer.concat([
    Buffer.from('openssh-key-v1\0'),
    str('none'),
    str('none'),
    str(''),
    u32(1),
    str(pub),
    str(body)
  ])
  const b64 = all.toString('base64').replace(/(.{70})/g, '$1\n').trimEnd()
  return `-----BEGIN OPENSSH PRIVATE KEY-----\n${b64}\n-----END OPENSSH PRIVATE KEY-----\n`
}
