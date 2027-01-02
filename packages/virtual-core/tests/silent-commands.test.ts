import { expect, test, vi } from 'vitest'
import {
  Virtualizer,
  _resetIOSDetectionForTests,
  elementScroll,
} from '../src/index'
import { makeDeferralHarness, withFakeIOSUserAgent } from './helpers'

// A command whose write leaves the element where it was gets no scroll event.
// Where the element is at the target, and drawing the list cannot move that
// target, the next frame takes the position.

function inSafari(fn: () => void) {
  Object.defineProperty(navigator, 'userAgent', {
    value: 'AppleWebKit/605.1.15 Version/26.0 Safari/605.1.15',
    configurable: true,
  })
  _resetIOSDetectionForTests()
  try {
    fn()
  } finally {
    delete (navigator as any).userAgent
    _resetIOSDetectionForTests()
  }
}

// 50px rows in 200px, anchored to the end. Writes are clamped, and
// `el.scrollHeight` follows on commit.
function endList(
  count: number,
  options: Parameters<typeof makeDeferralHarness>[0] = {},
) {
  const h = makeDeferralHarness({ ios: false, ...options })
  const { v, el } = h
  const write = (to: number) => {
    el.scrollTop = Math.max(0, Math.min(to, el.scrollHeight - 200))
  }
  v.setOptions({
    ...v.options,
    count,
    anchorTo: 'end',
    scrollToFn: (offset, { adjustments = 0 }) => write(offset + adjustments),
  })
  const commit = () => {
    v.getVirtualItems()
    el.scrollHeight = Math.max(v.getTotalSize(), 200)
    v._willUpdate()
  }
  commit()
  return { ...h, write, commit }
}

// The last of three rows grows to 64px: the write of 14px is clamped to 0,
// with no scroll event, and a gesture keeps the commit from taking 0.
test.each(['none', 'wheel', 'tap'])(
  'scrollToIndex(0) settles on a list that never left 0 (gesture: %s)',
  async (gesture) => {
    const onSettled = vi.fn()
    const run = gesture === 'tap' ? withFakeIOSUserAgent : inSafari
    run(() => {
      const { v, el, touch, frame, commit } = endList(3)
      v.resizeItem(2, 64)
      if (gesture === 'wheel') el._dispatch('wheel')
      if (gesture === 'tap') {
        touch('touchstart')
        touch('touchend')
      }
      commit()
      expect(el.scrollTop).toBe(0)

      v.scrollToIndex(0, { onSettled })
      for (let i = 0; i < 4; i++) frame()
      expect([v.scrollOffset, el.scrollTop]).toEqual([0, 0])
    })
    await Promise.resolve()
    expect(onSettled.mock.calls).toEqual([[true]])
  },
)

test('the app is told about the position although the same rows are in view', () => {
  inSafari(() => {
    const { v, el, frame, commit } = endList(3)
    v.resizeItem(2, 64)
    el._dispatch('wheel')
    commit()
    v.scrollToIndex(0)
    const seen: Array<[number | null, boolean]> = []
    v.setOptions({
      ...v.options,
      onChange: (instance, sync) => seen.push([instance.scrollOffset, sync]),
    })
    frame()
    expect(seen).toEqual([[0, false]])
  })
})

test('a command settles when the row only grows after it', async () => {
  const onSettled = vi.fn()
  inSafari(() => {
    const { v, el, frame, commit } = endList(3)
    v.scrollToIndex(0, { onSettled })
    v.resizeItem(2, 64)
    el._dispatch('wheel')
    commit()
    for (let i = 0; i < 20; i++) frame()
    expect([v.scrollOffset, el.scrollTop]).toEqual([0, 0])
  })
  await Promise.resolve()
  expect(onSettled.mock.calls).toEqual([[true]])
})

test.each(['auto', 'smooth'] as const)(
  'a %s command settles at 0 when a row grew the list just past the viewport',
  async (behavior) => {
    const onSettled = vi.fn()
    const { v, el, frame, commit } = endList(3)
    // The sizer is not committed yet, so the write of 64px is clamped to 0.
    v.resizeItem(2, 114)
    expect(v.scrollOffset).toBe(64)

    v.scrollToOffset(0, { behavior, onSettled })
    commit()
    for (let i = 0; i < 4; i++) frame()
    expect([v.scrollOffset, el.scrollTop]).toEqual([0, 0])
    await Promise.resolve()
    expect(onSettled.mock.calls).toEqual([[true]])
  },
)

// React with `useDeferredValue` reads `getTotalSize()` well before the DOM
// has the new size. Until then the element is at its old end, where a command
// to the end must not settle.
//
// `drawn`: where the list is once the last row (130px among 100 rows, 92px
// among 3 with a 60px footer) is drawn.
type Command = (v: any, o: { onSettled: () => void }) => void
const toTheEnd: Array<[string, Command, drawn: [number, number]]> = [
  ['scrollToEnd', (v, o) => v.scrollToEnd(o), [4880, 52]],
  [
    'scrollToIndex(last)',
    (v, o) => v.scrollToIndex(v.options.count - 1, { align: 'end', ...o }),
    [4880, 52],
  ],
  [
    'scrollToIndex(last but one)',
    (v, o) => v.scrollToIndex(v.options.count - 2, { align: 'start', ...o }),
    [4880, 50],
  ],
]
const lateDraws = toTheEnd.flatMap(([name, go, drawn]) => [
  { name, go, count: 100, size: 130, footer: 0, drawn: drawn[0] },
  { name, go, count: 3, size: 92, footer: 60, drawn: drawn[1] },
])

test.each(lateDraws)(
  '$name waits until a row that grew is drawn ($count rows)',
  async ({ go, count, size, footer, drawn }) => {
    const onSettled = vi.fn()
    const { v, el, scroll, frame } = endList(count, {
      start: Math.max(count * 50 - 200, 0),
    })
    const before = el.scrollTop
    v.resizeItem(count - 1, size)
    v.getTotalSize()
    go(v, { onSettled })
    for (let i = 0; i < 6; i++) frame()
    await Promise.resolve()
    expect(el.scrollTop).toBe(before)
    expect(onSettled).not.toHaveBeenCalled()

    el.scrollHeight = v.getTotalSize() + footer
    v._willUpdate()
    for (let i = 0; i < 6; i++) {
      frame()
      if (el.scrollTop !== v.scrollOffset) scroll(true)
    }
    await Promise.resolve()
    expect([v.scrollOffset, el.scrollTop]).toEqual([drawn, drawn])
    expect(onSettled.mock.calls).toEqual([[true]])
  },
)

// A command to where the element already is must not hide that a row above grew:
// the content after the list would take the place of the missing 14px.
test('content after the list does not pass for a row that is not drawn yet', async () => {
  const onSettled = vi.fn()
  const { v, el, scroll, frame } = endList(40, { start: 1900 })
  el.scrollHeight = 2100
  scroll(true)
  v.resizeItem(0, 64)
  v.getTotalSize()
  v.scrollToOffset(1900)
  for (let i = 0; i < 3; i++) frame()
  v.scrollToEnd({ onSettled })
  for (let i = 0; i < 6; i++) frame()
  await Promise.resolve()
  expect(onSettled).not.toHaveBeenCalled()

  el.scrollHeight = v.getTotalSize() + 100
  v._willUpdate()
  for (let i = 0; i < 6; i++) {
    frame()
    if (el.scrollTop !== v.scrollOffset) scroll(true)
  }
  await Promise.resolve()
  expect([v.scrollOffset, el.scrollTop]).toEqual([1914, 1914])
  expect(onSettled.mock.calls).toEqual([[true]])
})

// A smooth scroll is under way until the element reports, and only until then.
test('a command settles in place after a smooth scroll has reported', async () => {
  const onSettled = vi.fn()
  const { v, el, write, scroll, frame } = endList(40, { start: 1800 })
  v.setOptions({
    ...v.options,
    scrollToFn: (offset, { adjustments = 0, behavior }) => {
      if (behavior !== 'smooth') write(offset + adjustments)
    },
  })
  v.scrollToOffset(0, { behavior: 'smooth' })
  scroll(true, 900)
  scroll(false, 1800)
  v.cancelScroll()
  // The write of 1814px is clamped: the row is not drawn yet.
  v.resizeItem(39, 64)
  expect([v.scrollOffset, el.scrollTop]).toEqual([1814, 1800])
  v.scrollToOffset(1800, { onSettled })
  el.scrollHeight = v.getTotalSize()
  for (let i = 0; i < 4; i++) frame()
  await Promise.resolve()
  expect([v.scrollOffset, el.scrollTop]).toEqual([1800, 1800])
  expect(onSettled.mock.calls).toEqual([[true]])
})

// (With content after them, the new rows can still fit where the old ones did.)
test.each([
  { rows: 3, last: 92, added: 2, footer: 0, end: 92 },
  { rows: 2, last: 64, added: 1, footer: 60, end: 24 },
])(
  'scrollToEnd waits until rows added after it are drawn (footer: $footer)',
  async ({ rows, last, added, footer, end }) => {
    const onSettled = vi.fn()
    const { v, el, scroll, frame } = endList(rows)
    v.resizeItem(rows - 1, last)
    v.scrollToEnd({ onSettled })
    v.setOptions({ ...v.options, count: rows + added })
    v.getTotalSize()
    for (let i = 0; i < 6; i++) frame()
    await Promise.resolve()
    expect(onSettled).not.toHaveBeenCalled()

    el.scrollHeight = v.getTotalSize() + footer
    v._willUpdate()
    for (let i = 0; i < 6; i++) {
      frame()
      if (el.scrollTop !== v.scrollOffset) scroll(true)
    }
    await Promise.resolve()
    expect([v.scrollOffset, el.scrollTop]).toEqual([end, end])
    expect(onSettled.mock.calls).toEqual([[true]])
  },
)

// The first command is where the element is, so nothing moves. The second one
// still has to see that the end will.
test.each([
  { name: 'a short list', count: 3, footer: 0, here: 0, end: 50 },
  { name: 'a list that scrolls', count: 40, footer: 0, here: 36, end: 1900 },
  { name: 'content after it', count: 40, footer: 100, here: 38, end: 2000 },
])(
  'scrollToEnd after another command waits until a row that grew is drawn ($name)',
  async ({ count, footer, here, end }) => {
    const onSettled = vi.fn()
    const { v, el, scroll, frame } = endList(count, { start: here * 50 })
    el.scrollHeight = Math.max(count * 50 + footer, 200)
    el.scrollTop = here * 50
    scroll(false)
    v.resizeItem(count - 2, 150)
    v.scrollToIndex(here, { align: 'start' })
    frame()
    v.scrollToEnd({ onSettled })
    for (let i = 0; i < 6; i++) frame()
    await Promise.resolve()
    expect(el.scrollTop).toBe(here * 50)
    expect(onSettled).not.toHaveBeenCalled()

    el.scrollHeight = v.getTotalSize() + footer
    v._willUpdate()
    for (let i = 0; i < 6; i++) {
      frame()
      if (el.scrollTop !== v.scrollOffset) scroll(true)
    }
    await Promise.resolve()
    expect([v.scrollOffset, el.scrollTop]).toEqual([end, end])
    expect(onSettled.mock.calls).toEqual([[true]])
  },
)

test('an offset past the end is not reached at the end of an undrawn list', async () => {
  const onSettled = vi.fn()
  const { v, el, frame } = endList(100, { start: 4800 })
  v.resizeItem(99, 130)
  v.getTotalSize()
  v.scrollToOffset(99999, { onSettled })
  for (let i = 0; i < 6; i++) frame()
  await Promise.resolve()
  expect([v.scrollOffset, el.scrollTop]).toEqual([4880, 4800])
  expect(onSettled).not.toHaveBeenCalled()
})

test('a command settles when `onChange` throws', async () => {
  const onSettled = vi.fn()
  inSafari(() => {
    const { v, el, frame, commit } = endList(3)
    v.resizeItem(2, 64)
    el._dispatch('wheel')
    commit()
    v.scrollToIndex(0, { onSettled })
    v.setOptions({
      ...v.options,
      onChange: () => {
        throw new Error('app')
      },
    })
    expect(frame).toThrow('app')
    for (let i = 0; i < 4; i++) frame()
  })
  await Promise.resolve()
  expect(onSettled.mock.calls).toEqual([[true]])
})

test('a correction clamped during the command does not move the list later', () => {
  inSafari(() => {
    const { v, el, frame, expireTail, commit } = endList(3)
    v.scrollToIndex(0)
    v.resizeItem(2, 64)
    el._dispatch('wheel')
    commit()
    for (let i = 0; i < 4; i++) frame()
    // (The wheel ends.)
    expireTail()
    expect(v.scrollState).toBeNull()

    v.setOptions({ ...v.options, count: 8 })
    commit()
    frame()
    expect([v.scrollOffset, el.scrollTop]).toEqual([0, 0])
  })
})

test('a row that grows before the command settles is still followed', () => {
  inSafari(() => {
    const { v, el, frame, commit } = endList(3)
    v.scrollToIndex(0)
    v.resizeItem(2, 64)
    el._dispatch('wheel')
    commit()
    frame()
    expect(v.scrollOffset).toBe(0)
    // Held for the wheel. (The write of 14px is not waited for any more.)
    v.resizeItem(1, 150)
    expect([v.scrollOffset, el.scrollTop]).toEqual([100, 0])
  })
})

test('a position that was taken is held for two frames, like a reported one', async () => {
  const onSettled = vi.fn()
  const { v, frame, commit } = endList(3)
  v.scrollToIndex(0, { onSettled })
  frame()
  v.resizeItem(0, 64)
  // (Drawn without `_willUpdate`, which would take 0 by itself.)
  v.getTotalSize()
  frame()
  expect(v.scrollOffset).toBe(0)
  frame()
  await Promise.resolve()
  expect(onSettled).not.toHaveBeenCalled()
  frame()
  commit()
  await Promise.resolve()
  expect(onSettled.mock.calls).toEqual([[true]])
})

test('a second command before the first is reported waits for the scroll event', () => {
  const { v, el, scroll, frame } = endList(100)
  v.scrollToIndex(20, { align: 'start' })
  expect(el.scrollTop).toBe(1000)
  // Written where the element is already, but the event of the first write is
  // still to come.
  v.scrollToOffset(1000)
  for (let i = 0; i < 4; i++) frame()
  expect(v.scrollOffset).toBe(0)
  expect(v.scrollState).not.toBeNull()

  scroll(true)
  expect(v.scrollOffset).toBe(1000)
  frame()
  frame()
  expect(v.scrollState).toBeNull()
})

test('a command settles at 0 on a new element that has not reported yet', async () => {
  const onSettled = vi.fn()
  const { v, el, scroll, frame } = endList(100)
  scroll(false, 500)
  const next = { ...el, scrollTop: 0, scrollHeight: 200 }
  v.setOptions({
    ...v.options,
    count: 3,
    getScrollElement: () => next,
    scrollToFn: (offset, { adjustments = 0 }) => {
      const max = next.scrollHeight - next.clientHeight
      next.scrollTop = Math.max(0, Math.min(offset + adjustments, max))
    },
    // Like the real one, which reports nothing until the first scroll.
    observeElementOffset: () => () => {},
  })
  v._willUpdate()
  v.resizeItem(2, 114)
  v.scrollToOffset(0, { onSettled })
  next.scrollHeight = v.getTotalSize()
  v._willUpdate()
  for (let i = 0; i < 4; i++) frame()
  await Promise.resolve()
  expect([v.scrollOffset, next.scrollTop]).toEqual([0, 0])
  expect(onSettled.mock.calls).toEqual([[true]])
})

// A `scrollToFn` that writes in the next frame. Nothing is reported until the
// element first moves, like a real one.
function lateList(options: Partial<Virtualizer<any, any>['options']> = {}) {
  const h = makeDeferralHarness({ ios: false })
  let el = h.el
  let report: (offset: number, isScrolling: boolean) => void = () => {}
  const element = { ...h.el, scrollTop: 0 }
  const v = new Virtualizer<any, any>({
    ...h.v.options,
    getScrollElement: () => el,
    scrollToFn: (offset, { adjustments = 0 }) => {
      element.ownerDocument.defaultView.requestAnimationFrame(() => {
        element.scrollTop = offset + adjustments
      })
    },
    observeElementOffset: (_, cb) => {
      report = cb
      return () => {}
    },
    ...options,
  })
  el = element
  v._willUpdate()
  h.frame()
  let reported = element.scrollTop
  // Frames with their scroll events, reported one frame late.
  const play = (frames: number) => {
    for (let i = 0; i < frames; i++) {
      if (element.scrollTop !== reported) {
        report((reported = element.scrollTop), true)
      }
      h.frame()
    }
  }
  return { v, el: element, play }
}

test('the first command waits for its scroll event when the write lands a frame late', async () => {
  const onSettled = vi.fn()
  const { v, el, play } = lateList()
  v.scrollToIndex(20, { align: 'start', onSettled })
  play(1)
  expect([v.scrollOffset, el.scrollTop]).toEqual([0, 1000])
  // Measured before the event comes.
  v.resizeItem(10, 80)
  play(8)
  await Promise.resolve()
  expect([v.scrollOffset, el.scrollTop]).toEqual([1030, 1030])
  expect(onSettled.mock.calls).toEqual([[true]])
})

// The correction of 64px is still to be written when the command finds the
// element at 0. It lands before the command's own write, or after it.
test.each([
  // (The 64px land after the commit took the end, so they read as the user's.)
  { late: 3, first: 'row', reached: false },
  { late: 2, first: 'command', reached: true },
  { late: 3, first: 'command', reached: true },
])(
  'scrollToIndex(0) ends at 0 when writes land $late frames late ($first first)',
  async ({ late, first, reached }) => {
    const calls: Array<[boolean, number]> = []
    const { v, el, write, scroll, frame, commit } = endList(3)
    const win = el.ownerDocument.defaultView
    v.setOptions({
      ...v.options,
      scrollToFn: (offset, { adjustments = 0 }) => {
        const wait = (frames: number) => {
          if (frames === 0) write(offset + adjustments)
          else win.requestAnimationFrame(() => wait(frames - 1))
        }
        wait(late)
      },
    })
    let reported = 0
    const play = async (frames: number) => {
      for (let i = 0; i < frames; i++) {
        if (el.scrollTop !== reported) scroll(true, (reported = el.scrollTop))
        frame()
        await Promise.resolve()
      }
    }
    const command = () =>
      v.scrollToIndex(0, {
        align: 'start',
        onSettled: (result) => calls.push([result, el.scrollTop]),
      })
    if (first === 'row') {
      v.resizeItem(0, 114)
      commit()
      await play(1)
      command()
    } else {
      command()
      await play(1)
      v.resizeItem(0, 114)
      await play(2)
      commit()
    }
    await play(20)
    expect([v.scrollOffset, el.scrollTop]).toEqual([0, 0])
    expect(calls).toEqual([[reached, 0]])
  },
)

test('a correction that is still to be written is waited for', async () => {
  const onSettled = vi.fn()
  const { v, el, play } = lateList({ lanes: 2 })
  v.scrollToIndex(40, { align: 'start', onSettled })
  play(2)
  expect([v.scrollOffset, el.scrollTop]).toEqual([1000, 1000])
  // In the other lane: the element moves, the target does not.
  v.resizeItem(37, 80)
  expect([v.scrollOffset, el.scrollTop]).toEqual([1030, 1000])
  play(8)
  await Promise.resolve()
  expect([v.scrollOffset, el.scrollTop]).toEqual([1000, 1000])
  expect(onSettled.mock.calls).toEqual([[true]])
})

test('a list enabled again while hidden does not take the 0 a hidden element reads', () => {
  const { v, el, scroll, frame } = endList(100, { start: 1000 })
  scroll(false)
  v.setOptions({ ...v.options, enabled: false })
  v._willUpdate()
  // `display: none`: the element reads 0 and gets its position back on show.
  el.scrollTop = 0
  v.setOptions({
    ...v.options,
    enabled: true,
    scrollToFn: () => {},
    observeElementOffset: () => () => {},
  })
  v._willUpdate()
  v.scrollToIndex(0)
  for (let i = 0; i < 4; i++) frame()
  expect(v.scrollOffset).toBe(1000)
})

test('a window in an iframe that is not displayed is not taken as at 0', async () => {
  const onSettled = vi.fn()
  const { v, el, frame } = endList(100, { start: 1000 })
  const win: any = {
    ...el.ownerDocument.defaultView,
    scrollX: 0,
    scrollY: 0,
    innerWidth: 0,
    innerHeight: 0,
    document: { documentElement: { scrollWidth: 0, scrollHeight: 0 } },
  }
  win.window = win
  v.setOptions({
    ...v.options,
    getScrollElement: () => win,
    scrollToFn: () => {},
    observeElementOffset: () => () => {},
  })
  v._willUpdate()
  v.scrollToIndex(0, { onSettled })
  for (let i = 0; i < 6; i++) frame()
  await Promise.resolve()
  expect(v.scrollOffset).toBe(1000)
  expect(onSettled).not.toHaveBeenCalled()
})

// The `scrollToFn` of examples/react/smooth-scroll, as it is there: a second of
// writes that starts a frame after the call, and stops when a newer one starts.
function animatedList(
  count: number,
  options?: Parameters<typeof makeDeferralHarness>[0],
) {
  const h = endList(count, options)
  const { v, el, write, scroll, advance, frame } = h
  let time = 0
  // (Not the harness's frames: a new command cancels all of those.)
  const steps: Array<() => void> = []
  const Date = { now: () => time }
  const requestAnimationFrame = (step: () => void) => steps.push(step)
  const parentRef = { current: el }
  const scrollingRef: { current?: number } = {}
  // Like an element that only has whole pixels.
  el.scrollTo = ({ top }: { top: number }) => write(Math.round(top))

  function easeInOutQuint(t: number) {
    return t < 0.5 ? 16 * t * t * t * t * t : 1 + 16 * --t * t * t * t * t
  }

  const scrollToFn: typeof v.options.scrollToFn = (
    offset,
    canSmooth,
    instance,
  ) => {
    const duration = 1000
    const start = parentRef.current?.scrollTop || 0
    const startTime = (scrollingRef.current = Date.now())

    const run = () => {
      if (scrollingRef.current !== startTime) return
      const now = Date.now()
      const elapsed = now - startTime
      const progress = easeInOutQuint(Math.min(elapsed / duration, 1))
      const interpolated = start + (offset - start) * progress

      if (elapsed < duration) {
        elementScroll(interpolated, canSmooth, instance)
        requestAnimationFrame(run)
      } else {
        elementScroll(interpolated, canSmooth, instance)
      }
    }

    requestAnimationFrame(run)
  }
  v.setOptions({ ...v.options, scrollToFn })

  let reported = el.scrollTop
  // Frames with their scroll events, reported one frame late.
  const play = (frames: number) => {
    for (let i = 0; i < frames; i++) {
      time += 16
      advance(16)
      if (el.scrollTop !== reported) scroll(true, (reported = el.scrollTop))
      steps.splice(0).forEach((step) => step())
      frame()
    }
  }
  return { ...h, play }
}

test('a command on a short list is not done before its scrollToFn has moved the element', async () => {
  const onSettled = vi.fn()
  const { v, el, play } = animatedList(5, { start: 50 })
  v.scrollToIndex(0, { behavior: 'smooth', onSettled })
  // The animation starts slowly: for 200ms the element stays at 50.
  play(12)
  expect(el.scrollTop).toBe(50)
  while (el.scrollTop > 1) {
    await Promise.resolve()
    expect(onSettled).not.toHaveBeenCalled()
    play(1)
  }
  play(70)
  await Promise.resolve()
  expect([v.scrollOffset, el.scrollTop]).toEqual([0, 0])
  expect(onSettled.mock.calls).toEqual([[true]])
})

// Before the first one has moved the element, and halfway.
test.each([5, 31])(
  'a second command ends the animation of the first one (after %i frames)',
  async (frames) => {
    const first = vi.fn()
    const second = vi.fn()
    const { v, el, play } = animatedList(7, { start: 150 })
    v.scrollToIndex(0, { behavior: 'smooth', onSettled: first })
    play(frames)
    const at = el.scrollTop
    v.scrollToIndex(1, {
      align: 'start',
      behavior: 'smooth',
      onSettled: second,
    })
    play(12)
    await Promise.resolve()
    expect(first.mock.calls).toEqual([[false]])
    expect(second).not.toHaveBeenCalled()
    expect(el.scrollTop).toBe(at)
    play(130)
    await Promise.resolve()
    expect([v.scrollOffset, el.scrollTop]).toEqual([50, 50])
    expect(first).toHaveBeenCalledTimes(1)
    expect(second.mock.calls).toEqual([[true]])
  },
)

// (Without `behavior: 'smooth'` the first step is read as the user scrolling,
// so the command is given up, while the animation still lands.)
test.each(['auto', 'smooth'] as const)(
  'a scrollToFn that animates by itself is not taken as there before it moved (%s)',
  async (behavior) => {
    const onSettled = vi.fn()
    const { v, el, frame, play } = animatedList(100)
    v.scrollToIndex(20, { align: 'start', behavior, onSettled })
    frame()
    expect([v.scrollOffset, el.scrollTop]).toEqual([0, 0])
    play(30)
    expect(el.scrollTop).toBeGreaterThan(0)
    expect(el.scrollTop).toBeLessThan(1000)

    // Somewhere else on the way: not taken as there either.
    const at = [v.scrollOffset, el.scrollTop]
    v.scrollToIndex(5, { align: 'start', behavior, onSettled })
    expect([v.scrollOffset, el.scrollTop]).toEqual(at)
    play(140)
    await Promise.resolve()
    expect([v.scrollOffset, el.scrollTop]).toEqual([250, 250])
    expect(onSettled.mock.calls).toEqual([[false], [behavior === 'smooth']])
  },
)

test('a scrollToFn that animates by itself settles where the element already is', async () => {
  const onSettled = vi.fn()
  const { v, el, play, commit } = animatedList(3)
  v.resizeItem(2, 114)
  v.cancelScroll()
  expect([v.scrollOffset, el.scrollTop]).toEqual([64, 0])
  v.scrollToOffset(0, { onSettled })
  commit()
  play(5)
  await Promise.resolve()
  expect([v.scrollOffset, el.scrollTop]).toEqual([0, 0])
  expect(onSettled.mock.calls).toEqual([[true]])
})

test('iOS 27: a command that waited for the fling settles where the element already is', async () => {
  const onSettled = vi.fn()
  const { v, el, run, scroll, touch, expireTail, play } = animatedList(100, {
    ios: true,
    ios27: true,
    start: 20,
  })
  touch('touchstart')
  run(() => scroll(true, 10))
  touch('touchend')
  run(() => {
    scroll(true, 0)
    // Held for the fling.
    v.shouldAdjustScrollPositionOnItemSizeChange = () => true
    v.resizeItem(0, 350)
    v.scrollToOffset(0, { onSettled })
  })
  expect(v.scrollState?.phase).toBe('queued')
  expect([v.scrollOffset, el.scrollTop]).toEqual([300, 0])

  // The fling ends: the 300px are written, then the command, before the
  // element has moved.
  expireTail()
  run(() => play(5))
  await Promise.resolve()
  expect([v.scrollOffset, el.scrollTop]).toEqual([0, 0])
  expect(onSettled.mock.calls).toEqual([[true]])
})
