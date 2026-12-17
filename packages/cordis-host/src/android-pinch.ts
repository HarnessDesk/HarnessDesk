import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { IosAction } from './ios-types.js'
import { runDevice } from './device-exec.js'

// input motionevent has one pointer. A second DOWN would reset the gesture.
// Compile only this host-owned program. No APK or persistent service is installed.
const source = `
import android.app.Instrumentation;
import android.os.SystemClock;
import android.view.InputDevice;
import android.view.MotionEvent;

public final class Pinch {
  private static final Instrumentation input = new Instrumentation();
  private static void send(long start, int action, int count, float x, float y, float distance) {
    MotionEvent.PointerProperties[] props = new MotionEvent.PointerProperties[count];
    MotionEvent.PointerCoords[] coords = new MotionEvent.PointerCoords[count];
    for (int i = 0; i < count; i++) {
      props[i] = new MotionEvent.PointerProperties();
      props[i].id = i;
      props[i].toolType = MotionEvent.TOOL_TYPE_FINGER;
      coords[i] = new MotionEvent.PointerCoords();
      coords[i].x = x + (i == 0 ? -1 : 1) * distance / 2;
      coords[i].y = y;
      coords[i].pressure = 1;
      coords[i].size = 1;
    }
    MotionEvent event = MotionEvent.obtain(start, SystemClock.uptimeMillis(), action, count,
      props, coords, 0, 0, 1, 1, 0, 0, InputDevice.SOURCE_TOUCHSCREEN, 0);
    try { input.sendPointerSync(event); } finally { event.recycle(); }
  }
  public static void main(String[] args) {
    float x = Float.parseFloat(args[0]), y = Float.parseFloat(args[1]);
    float from = Float.parseFloat(args[2]), to = Float.parseFloat(args[3]);
    int duration = Integer.parseInt(args[4]), second = 1 << MotionEvent.ACTION_POINTER_INDEX_SHIFT;
    long start = SystemClock.uptimeMillis();
    send(start, MotionEvent.ACTION_DOWN, 1, x, y, from);
    try {
      send(start, MotionEvent.ACTION_POINTER_DOWN | second, 2, x, y, from);
      for (int t = 0; t < duration;) {
        t = Math.min(duration, t + 16);
        SystemClock.sleep(Math.max(0, start + t - SystemClock.uptimeMillis()));
        send(start, MotionEvent.ACTION_MOVE, 2, x, y, from + (to - from) * t / duration);
      }
      send(start, MotionEvent.ACTION_POINTER_UP | second, 2, x, y, to);
      send(start, MotionEvent.ACTION_UP, 1, x, y, to);
    } catch (RuntimeException e) {
      send(start, MotionEvent.ACTION_CANCEL, 1, x, y, to);
      throw e;
    }
    System.out.println("pinch complete");
  }
}`

async function compile(folder: string, signal?: AbortSignal) {
  const sdk = process.env['ANDROID_HOME'] || process.env['ANDROID_SDK_ROOT'] || join(homedir(), 'Library/Android/sdk')
  const latest = async (dir: string, pattern: RegExp) => {
    const base = join(sdk, dir)
    const version = (await readdir(base)).filter(v => pattern.test(v)).sort((a,b) => a.localeCompare(b, 'en', { numeric: true })).at(-1)
    if (!version) throw new Error('Missing ' + dir)
    return join(base, version)
  }
  const jar = join(await latest('platforms', /^android-\d+$/), 'android.jar')
  const d8 = join(await latest('build-tools', /^\d+\.\d+\.\d+$/), 'd8')
  const java = join(folder, 'Pinch.java')
  await writeFile(java, source)
  const options = { what: 'Preparing two-pointer input', signal, timeoutMs: 30000 }
  await runDevice('javac', ['-proc:none', '--release', '8', '-classpath', jar, java], options)
  await runDevice(d8, ['--min-api', '26', '--lib', jar, '--output', folder, join(folder, 'Pinch.class')], options)
}

export async function pinch(action: Extract<IosAction, { kind: 'pinch' }>, adb: (args: string[]) => Promise<string>,
  signal?: AbortSignal, prepare = compile) {
  const api = Number(await adb(['shell', 'getprop', 'ro.build.version.sdk']))
  if (!Number.isInteger(api) || api < 26) throw new Error('Pinch needs two pointers and Android API 26 or newer.')
  const folder = await mkdtemp(join(tmpdir(), 'hd-pinch-'))
  const remote = '/data/local/tmp/hd-' + randomUUID() + '.dex'
  try {
    await prepare(folder, signal).catch(() => { throw new Error('Pinch needs a JDK and Android SDK platform and build tools with d8.') })
    try {
      await adb(['push', join(folder, 'classes.dex'), remote])
      await adb(['shell', 'chmod', '444', remote])
      const args = [action.center.x, action.center.y, action.startDistance, action.endDistance, action.durationMs]
      const result = await adb(['shell', 'CLASSPATH=' + remote, 'app_process', '/system/bin', 'Pinch', ...args.map(String)])
      if (!result.includes('pinch complete')) throw new Error('No completion acknowledgement.')
    } catch (error) {
      throw new Error('This device could not inject two pointers. ' + String(error).slice(0, 300))
    } finally { await adb(['shell', 'rm', '-f', remote]).catch(() => {}) }
  } finally { await rm(folder, { recursive: true, force: true }) }
}
