'use strict'
const asyncHooks = require('async_hooks')

const cache = new Map()// WeakMap maybe?
let resourcesCount = 0

const asyncHooksRegExNode8 = /\((internal\/)?async_hooks\.js:/
const asyncHooksRegExNode16 = /node:internal\/async_hooks:/

function isAsyncHooksFrame (frame) {
  return asyncHooksRegExNode16.test(frame) || asyncHooksRegExNode8.test(frame)
}

function cleanStack (stack) {
  // This part is opinionated, but it's here to avoid confusing people with
  // internals. Node >=16 emits async_hooks frames both at the top (init) and at
  // the bottom (callbackTrampoline) of the captured stack, so we drop the
  // leading "Error" line and filter out every async_hooks frame wherever it
  // appears rather than relying on their position.
  return stack
    .split('\n')
    .slice(1)
    .filter((frame) => !isAsyncHooksFrame(frame))
}

module.exports = (callback, options) => {
  let continuityId
  options = options || {}
  options.threshold = (options.threshold || 20)
  options.resourcesCap = (options.resourcesCap || 0)
  // How many stack frames to capture per async resource. Deeper stacks make
  // Error.captureStackTrace disproportionately more expensive, so lowering this
  // is the biggest lever for reducing overhead. Defaults to Infinity to keep
  // full stacks (previous behaviour).
  const stackTraceLimit = ('stackTraceLimit' in options) ? options.stackTraceLimit : Infinity
  const asyncHook = asyncHooks.createHook({ init, before, after, destroy })

  const debugLog = (title, message) => (options.debug && process._rawDebug(title, message))

  function init (asyncId, type, triggerAsyncId, resource) {
    const e = {}
    // Scope the stack depth to our own capture instead of mutating the global
    // Error.stackTraceLimit, which would slow down every error in the host app.
    const previousLimit = Error.stackTraceLimit
    Error.stackTraceLimit = stackTraceLimit
    Error.captureStackTrace(e, init)
    Error.stackTraceLimit = previousLimit
    debugLog('init', asyncId)
    // Keep the Error and only turn it into a string when a block is actually
    // reported. V8 formats the stack lazily on first `.stack` access, so this
    // avoids paying the (expensive) formatting cost for the overwhelming
    // majority of async resources that never block.
    const cached = { asyncId, type, error: e }
    if (options.resourcesCap > resourcesCount) {
      cached.resource = resource
      resourcesCount += 1
    }
    cache.set(asyncId, cached)
  }

  function before (asyncId) {
    debugLog('before', asyncId)
    if (options.trimFalsePositives) {
      continuityId = asyncId
    }
    const cached = cache.get(asyncId)
    if (!cached) { return }
    cached.t0 = hrtime()
  }

  function after (asyncId) {
    debugLog('after', asyncId)
    if (options.trimFalsePositives && continuityId !== asyncId) {
      // drop for interuptions
      return
    }
    const cached = cache.get(asyncId)
    if (!cached) { return }
    const t1 = hrtime()
    const dt = (t1 - cached.t0) / 1000
    // process._rawDebug(dt > options.threshold, options.threshold, dt, cached)
    if (dt > options.threshold) {
      const stack = cached.error.stack
      debugLog('stack', stack)
      callback(dt, cleanStack(stack), {
        type: cached.type,
        resource: cached.resource
      })
    }
  }

  function destroy (asyncId) {
    const cached = cache.get(asyncId)
    if (!cached) { return }
    if (cached.resource) {
      resourcesCount -= 1
    }
    cache.delete(asyncId)
  }

  asyncHook.enable()
  return {
    stop: () => {
      asyncHook.disable()
    }
  }
}

function hrtime () {
  const t = process.hrtime()
  return t[0] * 1000000 + t[1] / 1000
}
