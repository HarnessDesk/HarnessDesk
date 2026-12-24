/**
 * Which version comes next. Counted from what is published (the v* tags), not
 * from package.json, so asking twice before publishing gives the same answer.
 *
 *   (nothing) or beta   0.8.0-beta.1 -> 0.8.0-beta.2; from a finished 0.8.0, 0.9.0-beta.1
 *   stable              0.8.0-beta.2 -> 0.8.0
 *   patch, minor, major counted from the last finished release
 *   X.Y.Z[-beta.N]      that version, if updates can still go forward to it
 */
const SHAPE = /^(\d+)\.(\d+)\.(\d+)(?:-beta\.(\d+))?$/

const parse = version => {
  const match = SHAPE.exec(version)
  if (!match) throw new Error(`"${version}" doesn't look like X.Y.Z or X.Y.Z-beta.N`)
  const [major, minor, patch] = match.slice(1, 4).map(Number)
  return { major, minor, patch, beta: match[4] === undefined ? null : Number(match[4]) }
}

/** Below zero when `a` is older. A beta is older than the release it leads to. */
export const compareVersions = (a, b) => {
  const [x, y] = [parse(a), parse(b)]
  return x.major - y.major || x.minor - y.minor || x.patch - y.patch || (x.beta ?? Infinity) - (y.beta ?? Infinity) || 0
}

export const nextVersion = (ask, published) => {
  const all = published.filter(version => SHAPE.test(version)).sort(compareVersions)
  const newest = all.at(-1)
  const finished = all.filter(version => !version.includes('-')).at(-1) ?? '0.0.0'
  const last = parse(newest ?? '0.0.0')
  const base = parse(finished)
  let version
  switch (ask ?? 'beta') {
    case 'beta':
      version = last.beta === null ? `${last.major}.${last.minor + 1}.0-beta.1` : `${last.major}.${last.minor}.${last.patch}-beta.${last.beta + 1}`
      break
    case 'stable':
      if (last.beta === null) throw new Error(`there is no beta after ${finished} to finish; say patch, minor, major or a version`)
      version = `${last.major}.${last.minor}.${last.patch}`
      break
    case 'patch': version = `${base.major}.${base.minor}.${base.patch + 1}`; break
    case 'minor': version = `${base.major}.${base.minor + 1}.0`; break
    case 'major': version = `${base.major + 1}.0.0`; break
    default: version = ask
  }
  // An update never goes back, so neither may a version. A repair to the
  // finished line may be older than a beta, but never than a finished release.
  const floor = parse(version).beta === null ? finished : newest
  if (all.includes(version)) throw new Error(`${version} is already published`)
  if (floor && compareVersions(version, floor) < 0) throw new Error(`${version} is older than ${floor}, which is already published`)
  return version
}
