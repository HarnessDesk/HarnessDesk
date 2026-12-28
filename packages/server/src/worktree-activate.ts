import { createHash } from 'node:crypto'

/**
 * The scripts that start a Python environment, as an installer writes them.
 *
 * People put their keys in these, and nothing about such a file says when. So
 * one is the installer's only when it is, to the letter, a text that Python's
 * own `venv` (3.9 to 3.15) or uv (0.3 to 0.14) writes for this environment.
 * Only the digests of those texts are here, taken with what differs left out:
 * where the environment is, what its prompt says and the number of its Python.
 * A text of a version nobody has listed is not known, and is named.
 */
const KNOWN: ReadonlySet<string> = new Set(`
004d263775000060bff27b822fa5bdae 02d37ac11332f93b3b50db746737c128 08dd6fdea583c7c61d69976be18edb58 09bf3eb88dea428fb003a76352cf7ab9
0aa9a6bdc83b5c220229fbcd27634248 0d2b3468e9dfba613ca755032b1e6620 0e6fd808c945dd92b89e591aac361e9a 113500c6f147ac68ecebde3a131a2919
15a558ae6cfccf203ee764ebff29c8f8 2154b48bfd89d81c1504fb99e51a0cfb 2323106671cdbe822800e425316f3298 237e9cd9d0657169dac0b050ea413a9d
2a46ed25df7be728003caf2af148c8ac 2cbf701bacff39703dbdcbcb6af8928e 2d89c59b1bcbf18a5aedb988ac446d5a 2e5d934ad928528f18be169eed491f4c
2eb8ebd3a97636c63779906af93dad61 322024584747f3839830d26afb2e405b 322aeb9b2751747a4668757212e386a2 36a1763c20669c19bafda1e38033cf8c
3a1eb0d9f03e0c861b2d3410e78de274 3a308ff9b562a5e48419bd413670cb8f 3a8a32630c8523f31c2e2cbb1be266a7 3da5ec5ce4afdbfe8c35796a88f0cc4d
407306a55c1194e910fd2f57c80f743d 42eb6b9564c661ff212ade2c9a3e7733 436c0d4566048dfdfe3544a2af938448 450e3f572cae9048e798935c507bdc3c
4fc7fd2553c4132c6cee9701879b42e3 5048933e070dfd063dcff5ab368ddfac 51be0c28dc75cdb89d592bde6ad7a29c 55e5b7c4844747ee05b516fb347ff9fb
57755d80adfcd89d8a4af9fd4c44d2b5 5aa986b6c216c38ed715530ce1ce9438 5c1247c9e197b925b319f1724e7c09e0 5e3b1bdec904b8eb09a228c1aa95b7a2
5f4d6ebf3a7ef28fb3ef89a6d8f02b47 6bfcc77d09ee9def0fc9f64fd96c0f5d 6dc697de198695f9e519e6a4bbe296d8 709e81c2aee232b34029d6d25c2da4d1
7279ce230e2c797669f3023835232671 7777a8b820163196bd9665d3006c7189 78dfd42cf279a80b9588881606f1cf74 78e92217a9380caaccc1a7fe0a5623a8
89e791ea357564d53a78dca1806a8e2d 8b7c6088dff4e48eda51c0412bc6eccd 8ccaeba64fae6787dc56be2660f2e289 8f79125efe5bcc78a9379bf6d8b520e2
92c8bb046b270be7a6851d2dac34dd15 92ddd197a43f966e077c6a6c22c1a090 94ded5faa44014173f052e50a1a053c8 98bdff457310c6ec289ec312e3d21c32
99dd3395dab04d25bbd72e67b876a919 9a17faad448b6018ab534369b03e3bb5 9b205eb1eba00fbbfd6ddd30f6e03f64 9b2baaebd835a41d811894297b3de196
9b5986bbc5f0b62a40095455ecda6feb 9bd6480f163aa4be93473876dc155c4b 9cdb7a21e92289cbf1793ac896a23e69 9eb19fe1ffae9129fcd8c01369c273ef
a3a064a46353d71e2a59076d00f2a274 a9bc1efeebab53a9f8eed85616934ca9 ab7780d84b6a823672bbbef102dcd92b af2aba6e3ffcb678fa83434d8c56a85b
af3db0173bea56b1606ccec0e20b3efa afcbe7d2138495831292ded5dcbbe0b1 b0022826feca7350b748544f54cb04db b00f1d382edcbfb6d7bc22159d4367a4
b263438f6cb7a0a74b46fe833bf7921e bd6558fa44b6366a584c73b94b3743bb c10b21c7da959f8014cd2b98e348dd7f c9857274b86e302e99313f4d3dfbd13f
cb3cc5ed7847e59d74caa1fd0d8bd997 cbf5c46f178a3c3239dcab1be714e149 cd039e7372fbf8faa4f8e651103831da cd9af347c58860dcf78dce6cf679ef0a
d2081e50441197a5e1ebce27cc982b0b d82c26ef08b96ebbd4d69784695619d8 dcf04853257f4d643904f108b3492a36 dcfa71aa03767d4524436bc2061f551a
e68c16f1e32b9925d5081637887fce66 ec6f0adf318f8f2e9eebca7410760802 ed306478d20190b8b0b44ec574a862d1 f072788fac2af37c1bcef0385d56c7e8
f4d6fdbd079585402f7d4b13c7362a86 f628911cec64284d8ac8f38edd8b14df f781d8e0495144d97b4ac588a81ebcef fa68eef03928af8636018c7132edc234
fe11ed0ddc706a1b33097f133be618b7 ff9a2c748154b1bd84d264d317cfdd46 fff2346667e3e170611452ddfeacc0b2 fffe3b4a11816026fa105dae3a6a202b
`.trim().split(/\s+/))

/** Python's release archives have one of these with the line ends of Windows. */
const digest = (text: string): string => createHash('sha256').update(text.replaceAll('\r\n', '\n')).digest('hex').slice(0, 32)

/** Each of the two with its quotes, if it has any: the installers quote only what needs it. */
export const withoutPlaces = (text: string, path: string, prompt: string): string =>
  [path, prompt].reduce((left, value, at) => value ? left.replaceAll(`'${value}'`, value).replaceAll(value, `\0${at}`) : left, text)
    .replace(/\bpython3\.\d+t?\b/g, 'python3')

/** `path` is where the environment is, and `settings` what its `pyvenv.cfg` holds. */
export const isActivateScript = (text: string, path: string, settings: string): boolean => {
  // One that was given no prompt has the name of its folder.
  const [, , told] = /^prompt *= *(['"]?)(.*?)\1\r?$/m.exec(settings) ?? []
  return KNOWN.has(digest(text)) || KNOWN.has(digest(withoutPlaces(text, path, told ?? '.venv')))
}
