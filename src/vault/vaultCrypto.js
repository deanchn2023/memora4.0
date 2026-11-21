// ============================================================
// vaultCrypto.js - 保险库加密原语（主进程）
//
// 设计：信封加密（Envelope Encryption）
//  - CMK（Content Master Key）= 随机 32 字节，是所有「高敏条目」的加密密钥
//  - CMK 不直接由密码派生，而是分别由「主密码」「恢复码」派生的 KEK 包裹
//  - 验证密码 = 尝试 GCM 解密包裹（失败即密码错误），无需单独保存密码哈希
//
// 仅依赖 Node 内置 crypto，可独立单测。
// ============================================================
const crypto = require('crypto');

const ALGO = 'aes-256-gcm';
const KEY_LEN = 32;
const SALT_LEN = 16;
const IV_LEN = 12;
const TAG_LEN = 16;

// PBKDF2 参数（NFR：较旧 10 万次提升）
const DEFAULT_ITERATIONS = 310000;
const KDF_DIGEST = 'sha512';

function deriveKEK(password, salt, iterations = DEFAULT_ITERATIONS) {
  return crypto.pbkdf2Sync(String(password), salt, iterations, KEY_LEN, KDF_DIGEST);
}

/** 异步派生 KEK（解锁时不冻结主进程事件循环） */
function deriveKEKAsync(password, salt, iterations = DEFAULT_ITERATIONS) {
  return new Promise((resolve, reject) => {
    crypto.pbkdf2(String(password), salt, iterations, KEY_LEN, KDF_DIGEST, (err, key) =>
      err ? reject(err) : resolve(key));
  });
}

/** 用密码包裹 CMK → 可持久化的记录 */
function wrapKey(cmk, password, iterations = DEFAULT_ITERATIONS) {
  const salt = crypto.randomBytes(SALT_LEN);
  const iv = crypto.randomBytes(IV_LEN);
  const kek = deriveKEK(password, salt, iterations);
  const cipher = crypto.createCipheriv(ALGO, kek, iv);
  const data = Buffer.concat([cipher.update(cmk), cipher.final()]);
  return {
    salt: salt.toString('hex'),
    iv: iv.toString('hex'),
    data: data.toString('hex'),
    tag: cipher.getAuthTag().toString('hex')
  };
}

/** 用密码解包 CMK；密码错误会抛 GCM 校验异常 */
function unwrapKey(record, password, iterations = DEFAULT_ITERATIONS) {
  const salt = Buffer.from(record.salt, 'hex');
  const iv = Buffer.from(record.iv, 'hex');
  const data = Buffer.from(record.data, 'hex');
  const tag = Buffer.from(record.tag, 'hex');
  const kek = deriveKEK(password, salt, iterations);
  const decipher = crypto.createDecipheriv(ALGO, kek, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]);
}

/** 异步解包 CMK（派生异步，解锁不阻塞事件循环）；密码错误抛 GCM 异常 */
async function unwrapKeyAsync(record, password, iterations = DEFAULT_ITERATIONS) {
  const salt = Buffer.from(record.salt, 'hex');
  const iv = Buffer.from(record.iv, 'hex');
  const data = Buffer.from(record.data, 'hex');
  const tag = Buffer.from(record.tag, 'hex');
  const kek = await deriveKEKAsync(password, salt, iterations);
  const decipher = crypto.createDecipheriv(ALGO, kek, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]);
}

/** 用 CMK 加密任意可序列化对象（单条目） */
function encryptJSON(cmk, obj) {
  const iv = crypto.randomBytes(IV_LEN);
  const cipher = crypto.createCipheriv(ALGO, cmk, iv);
  const plaintext = Buffer.from(JSON.stringify(obj), 'utf8');
  const data = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return {
    iv: iv.toString('hex'),
    data: data.toString('hex'),
    tag: cipher.getAuthTag().toString('hex')
  };
}

/** 用 CMK 解密对象；密文被篡改会抛异常 */
function decryptJSON(cmk, payload) {
  const plaintext = _decryptRaw(cmk, payload);
  return JSON.parse(plaintext.toString('utf8'));
}

/** 用 CMK 加密二进制（文件本体） */
function encryptBytes(cmk, buffer) {
  const iv = crypto.randomBytes(IV_LEN);
  const cipher = crypto.createCipheriv(ALGO, cmk, iv);
  const data = Buffer.concat([cipher.update(buffer), cipher.final()]);
  return {
    iv: iv.toString('hex'),
    data: data.toString('hex'),
    tag: cipher.getAuthTag().toString('hex')
  };
}

/** 用 CMK 解密二进制 */
function decryptBytes(cmk, payload) {
  return _decryptRaw(cmk, payload);
}

function _decryptRaw(cmk, payload) {
  const iv = Buffer.from(payload.iv, 'hex');
  const data = Buffer.from(payload.data, 'hex');
  const tag = Buffer.from(payload.tag, 'hex');
  const decipher = crypto.createDecipheriv(ALGO, cmk, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]);
}

/** 生成人类可读恢复码，如 K7XQ-4M9Z-TP2F-6BDE（去除易混字符） */
function generateRecoveryCode() {
  // 去掉 0/O、1/I/L 等易混字符
  const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  const groups = [];
  for (let g = 0; g < 4; g++) {
    let s = '';
    const bytes = crypto.randomBytes(4);
    for (let i = 0; i < 4; i++) s += ALPHABET[bytes[i] % ALPHABET.length];
    groups.push(s);
  }
  return groups.join('-');
}

/**
 * 强度校验：至少 8 位，且包含两类字符（字母 / 数字 / 其它）
 */
function validatePasswordStrength(password) {
  const pw = String(password || '');
  if (pw.length < 8) return false;
  let classes = 0;
  if (/[a-z]/.test(pw) || /[A-Z]/.test(pw)) classes++;
  if (/[0-9]/.test(pw)) classes++;
  if (/[^a-zA-Z0-9]/.test(pw)) classes++;
  return classes >= 2;
}

/** 初始化保险库加密：生成 CMK + 主密码包裹 + 恢复码包裹 */
function createVault(password, iterations = DEFAULT_ITERATIONS) {
  if (!validatePasswordStrength(password)) {
    const err = new Error('WEAK_PASSWORD');
    err.code = 'WEAK_PASSWORD';
    throw err;
  }
  const cmk = crypto.randomBytes(KEY_LEN);
  const recoveryCode = generateRecoveryCode();
  return {
    cmk,
    recoveryCode,
    file: {
      version: 1,
      algo: ALGO,
      kdf: 'pbkdf2',
      digest: KDF_DIGEST,
      iterations,
      password: wrapKey(cmk, password, iterations),
      recovery: wrapKey(cmk, recoveryCode, iterations)
    }
  };
}

/**
 * 修改主密码：用现有 CMK 重新包裹，同时生成新恢复码
 * @returns {{ file, recoveryCode }}
 */
function rotateCredentials(cmk, newPassword, iterations = DEFAULT_ITERATIONS) {
  if (!validatePasswordStrength(newPassword)) {
    const err = new Error('WEAK_PASSWORD');
    err.code = 'WEAK_PASSWORD';
    throw err;
  }
  const recoveryCode = generateRecoveryCode();
  return {
    recoveryCode,
    file: {
      version: 1,
      algo: ALGO,
      kdf: 'pbkdf2',
      digest: KDF_DIGEST,
      iterations,
      password: wrapKey(cmk, newPassword, iterations),
      recovery: wrapKey(cmk, recoveryCode, iterations)
    }
  };
}

module.exports = {
  ALGO,
  DEFAULT_ITERATIONS,
  deriveKEK,
  deriveKEKAsync,
  wrapKey,
  unwrapKey,
  unwrapKeyAsync,
  encryptJSON,
  decryptJSON,
  encryptBytes,
  decryptBytes,
  generateRecoveryCode,
  validatePasswordStrength,
  createVault,
  rotateCredentials
};
