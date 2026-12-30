// Loaded before a test's child process: Node as it is inside Electron, where `fs` shows an `.asar` file as a folder.
const Module = require('node:module')
const fs = require('node:fs')
const plain = { ...fs, promises: { ...fs.promises } }
const load = Module._load
Module._load = function (name, ...rest) { return name === 'original-fs' ? plain : load.call(this, name, ...rest) }
Object.defineProperty(process.versions, 'electron', { value: '42.0.0', enumerable: true })
let inode = 0n
fs.promises.lstat = async (path, options) => {
  const info = await plain.promises.lstat(path, options)
  if (!String(path).endsWith('.asar')) return info
  inode += 1n
  return Object.assign(Object.create(info), { ino: options?.bigint ? inode : Number(inode), isDirectory: () => true, isFile: () => false })
}
fs.promises.readdir = async (path, options) => String(path).endsWith('.asar') ? ['packed.js'] : plain.promises.readdir(path, options)
Module.syncBuiltinESMExports()
