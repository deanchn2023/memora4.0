/**
 * zipWriter.js
 * 零依赖流式 ZIP 打包器（主进程）
 *  - 逐项追加：readStream -> (可选 deflateRaw) -> 共享输出文件流
 *  - 本地头使用「数据描述符」(GP bit 3)，无需预知 CRC/大小，真正流式
 *  - finalize 写中央目录并结束输出
 * 支持 method: 0=STORE, 8=DEFLATE。顺序写入，不可并发 addFile。
 */
'use strict';

const fs = require('fs');
const zlib = require('zlib');
const stream = require('stream');

/* ---------- CRC32 ---------- */
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf, crc = 0xFFFFFFFF) {
  let c = crc;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  return c >>> 0;
}

const SIG_LOCAL = 0x04034b50;
const SIG_DESC = 0x08074b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;

function createZipWriter(outputPath, { level = 6 } = {}) {
  const out = fs.createWriteStream(outputPath, { mode: 0o600 });
  const central = [];
  let offset = 0;
  let closed = false;

  function writeBuf(buf) {
    return new Promise((resolve, reject) => {
      out.write(buf, (err) => (err ? reject(err) : resolve()));
    });
  }

  /** 将可读源流（经可选 transform）写入 out，但不结束 out；统计字节 */
  function pump(src, transforms, onRaw) {
    return new Promise((resolve, reject) => {
      let uncomp = 0; let comp = 0;
      let crc = 0xFFFFFFFF;
      let cur = src;

      // 先同步建立管道（pipe 会挂载自身数据监听），再挂原始 CRC 监听，
      // 保证两者都在首个 I/O 数据到达前就绪，避免压缩器漏掉开头字节。
      for (const tr of transforms) {
        cur = cur.pipe(tr);
        tr.on('error', reject);
      }

      src.on('data', (chunk) => {
        crc = crc32(chunk, crc);
        uncomp += chunk.length;
        if (onRaw) onRaw(chunk);
      });
      src.on('error', reject);

      cur.on('data', (chunk) => {
        comp += chunk.length;
        if (!out.write(chunk)) {
          cur.pause();
          out.once('drain', () => cur.resume());
        }
      });
      cur.on('error', reject);
      cur.on('end', () => resolve({ crc: (crc ^ 0xFFFFFFFF) >>> 0, uncomp, comp }));
    });
  }

  /**
   * @param name zip 内路径（正斜杠）
   * @param source 文件绝对路径 或 Buffer 或 Readable
   * @param {object} opts { store:boolean=true 用STORE，false 用DEFLATE }
   */
  async function addFile(name, source, { store = true, date = new Date() } = {}) {
    if (closed) throw new Error('ZIP_CLOSED');
    const entryName = String(name).replace(/\\/g, '/').replace(/^\/+/, '');
    const method = store ? 0 : 8;

    // 源
    let src;
    if (Buffer.isBuffer(source)) src = stream.Readable.from([source]);
    else if (typeof source === 'string') src = fs.createReadStream(source);
    else src = source;

    // 本地头（GP bit3，尺寸占位 0）
    const nameBuf = Buffer.from(entryName, 'utf8');
    const head = Buffer.alloc(30);
    head.writeUInt32LE(SIG_LOCAL, 0);
    head.writeUInt16LE(20, 4);            // version needed
    head.writeUInt16LE(0x0808, 6);        // GP bit 3 (data descriptor)
    head.writeUInt16LE(method, 8);
    head.writeUInt16LE(dosTime(date), 10);
    head.writeUInt16LE(dosDate(date), 12);
    head.writeUInt32LE(0, 14);            // crc
    head.writeUInt32LE(0, 18);            // comp size
    head.writeUInt32LE(0, 22);            // uncomp size
    head.writeUInt16LE(nameBuf.length, 26);
    head.writeUInt16LE(0, 28);            // extra len
    const localOffset = offset;
    await writeBuf(head); offset += head.length;
    await writeBuf(nameBuf); offset += nameBuf.length;

    const transforms = method === 8 ? [zlib.createDeflateRaw({ level })] : [];
    const { crc, uncomp, comp } = await pump(src, transforms);
    offset += comp;

    // 数据描述符
    const desc = Buffer.alloc(16);
    desc.writeUInt32LE(SIG_DESC, 0);
    desc.writeUInt32LE(crc, 4);
    desc.writeUInt32LE(comp, 8);
    desc.writeUInt32LE(uncomp, 12);
    await writeBuf(desc); offset += desc.length;

    central.push({ nameBuf, method, crc, comp, uncomp, localOffset, dosTime: dosTime(date), dosDate: dosDate(date) });
    return { name: entryName, uncomp, comp, crc };
  }

  async function finalize() {
    if (closed) return; closed = true;
    const cdStart = offset;
    for (const c of central) {
      const cd = Buffer.alloc(46);
      cd.writeUInt32LE(SIG_CENTRAL, 0);
      cd.writeUInt16LE(20, 4);            // version made by
      cd.writeUInt16LE(20, 6);            // version needed
      cd.writeUInt16LE(0x0808, 8);        // flags
      cd.writeUInt16LE(c.method, 10);
      cd.writeUInt16LE(c.dosTime, 12);
      cd.writeUInt16LE(c.dosDate, 14);
      cd.writeUInt32LE(c.crc, 16);
      cd.writeUInt32LE(c.comp, 20);
      cd.writeUInt32LE(c.uncomp, 24);
      cd.writeUInt16LE(c.nameBuf.length, 28);
      cd.writeUInt32LE(c.localOffset, 42);
      await writeBuf(cd); offset += cd.length;
      await writeBuf(c.nameBuf); offset += c.nameBuf.length;
    }
    const cdSize = offset - cdStart;
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(SIG_EOCD, 0);
    eocd.writeUInt16LE(central.length, 8);
    eocd.writeUInt16LE(central.length, 10);
    eocd.writeUInt32LE(cdSize, 12);
    eocd.writeUInt32LE(cdStart, 16);
    await writeBuf(eocd);
    await new Promise((resolve, reject) => out.end((err) => (err ? reject(err) : resolve())));
    return { entries: central.length, size: offset };
  }

  return { addFile, finalize };
}

function dosTime(d) {
  return ((d.getHours() & 31) << 11) | ((d.getMinutes() & 63) << 5) | (Math.floor(d.getSeconds() / 2) & 31);
}
function dosDate(d) {
  return (((d.getFullYear() - 1980) & 127) << 9) | (((d.getMonth() + 1) & 15) << 5) | (d.getDate() & 31);
}

module.exports = { createZipWriter, crc32 };
