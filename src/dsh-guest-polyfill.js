/*
 * dsh-guest-polyfill.js
 *
 * dsh web 工作台 guest 页（由本地 dsh web server 提供）的预加载垫片。
 *
 * 背景：dsh 0.1.5+ 的前端插件（pdf.js 等）使用了 Chromium 122+ 才有的全局
 * Iterator / 迭代器助手，以及 Promise.try(138+)、URL.parse(126+)、
 * Uint8Array.fromBase64(126+)、Symbol.dispose(125+) 等较新 API；
 * Electron 28 的 guest 为 Chromium 120，缺失这些 API 会导致插件在模块顶层
 * 抛 ReferenceError，整个 dsh 前端白屏。
 *
 * 本文件在 guest 的任何页面脚本之前执行（webview preload）。
 * 注入策略（两条路，互为兜底；垫片本身幂等，重复执行安全）：
 *   1. preload 作用域内直接执行 —— contextIsolation 关闭时写入页面主世界；
 *   2. 注入一段内联 classic <script> —— 即使 contextIsolation 开启，
 *      DOM 注入的 classic script 也在页面主世界编译执行，且早于 deferred
 *      的 ES module bundle。dsh server 不发送 CSP 头，内联脚本可运行。
 *
 * 本文件不使用任何 Node API；所有补丁在原生实现存在时一律跳过，
 * 未来 Electron 升级、Chromium 自带这些 API 后无副作用。
 */
(function () {
  'use strict';

  function applyPolyfills() {
    var G = globalThis;
    if (G.__dshGuestPolyfillApplied) return;
    G.__dshGuestPolyfillApplied = true;

    function def(target, key, value) {
      try {
        Object.defineProperty(target, key, {
          value: value,
          writable: true,
          configurable: true,
          enumerable: false,
        });
      } catch (e) {
        /* 极端环境下忽略 */
      }
    }

    /* ──────────────── Symbol.dispose / asyncDispose (Chrome 125) ──────────────── */
    try {
      if (typeof G.Symbol === 'function' && typeof Symbol.dispose === 'undefined') {
        def(Symbol, 'dispose', Symbol('Symbol.dispose'));
      }
      if (typeof G.Symbol === 'function' && typeof Symbol.asyncDispose === 'undefined') {
        def(Symbol, 'asyncDispose', Symbol('Symbol.asyncDispose'));
      }
    } catch (e) {}

    /* ──────────────── Promise.try (TC39 提案, Chrome 138) ──────────────── */
    if (typeof G.Promise === 'function' && typeof Promise.try !== 'function') {
      def(Promise, 'try', function PromiseTry(callbackfn) {
        var args = arguments.length > 1 ? Array.prototype.slice.call(arguments, 1) : [];
        return new Promise(function (resolve) {
          resolve(callbackfn.apply(undefined, args));
        });
      });
    }

    /* ──────────────── URL.parse (Chrome 126) ──────────────── */
    if (typeof G.URL === 'function' && typeof URL.parse !== 'function') {
      def(URL, 'parse', function URLParse(input, base) {
        try {
          return arguments.length >= 2 ? new URL(input, base) : new URL(input);
        } catch (e) {
          return null;
        }
      });
    }

    /* ──────────────── Uint8Array.fromBase64 (Chrome 126 提案子集) ──────────────── */
    if (typeof G.Uint8Array === 'function' && typeof Uint8Array.fromBase64 !== 'function') {
      def(Uint8Array, 'fromBase64', function fromBase64(input) {
        var clean = String(input).replace(/[^A-Za-z0-9+/=]/g, '');
        var bin = G.atob(clean);
        var out = new Uint8Array(bin.length);
        for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i) & 0xff;
        return out;
      });
    }

    /* ──────────────── Iterator Helpers / 全局 Iterator (Chrome 122) ──────────────── */
    if (typeof G.Iterator !== 'function' || typeof Iterator.from !== 'function') {
      installIteratorHelpers();
    }

    function installIteratorHelpers() {
      var IteratorPrototype = {};

      Object.defineProperty(IteratorPrototype, Symbol.iterator, {
        value: function () { return this; },
        writable: true,
        configurable: true,
      });

      function toIterator(value) {
        if (value == null) throw new TypeError('Iterator.from requires an iterable or iterator');
        if (typeof value.next === 'function') return value;
        var it = value[Symbol.iterator];
        if (typeof it !== 'function') throw new TypeError('value is not iterable');
        var obj = it.call(value);
        if (obj == null || typeof obj.next !== 'function') throw new TypeError('result is not an iterator');
        return obj;
      }

      /* 惰性包装器：kind = raw | map | filter | take | drop | flatMap */
      function Wrapped(source, kind, arg) {
        this._src = source;
        this._kind = kind;
        this._arg = arg;
        this._n = 0;
        this._limit = kind === 'take' || kind === 'drop' ? Number(arg) : 0;
        this._inner = null;
      }
      Wrapped.prototype = Object.create(IteratorPrototype);
      Wrapped.prototype.constructor = Wrapped;

      Wrapped.prototype.next = function () {
        var step, mapped, innerStep;
        for (;;) {
          switch (this._kind) {
            case 'raw':
              return this._src.next();

            case 'map':
              step = this._src.next();
              if (step.done) return step;
              return { value: this._arg(step.value, this._n++), done: false };

            case 'filter':
              step = this._src.next();
              if (step.done) return step;
              if (this._arg(step.value, this._n++)) return { value: step.value, done: false };
              break;

            case 'take':
              if (this._limit <= 0) return { value: undefined, done: true };
              step = this._src.next();
              if (!step.done) this._limit--;
              return step;

            case 'drop':
              if (this._limit > 0) {
                step = this._src.next();
                if (step.done) return step;
                this._limit--;
                break;
              }
              return this._src.next();

            case 'flatMap':
              if (this._inner) {
                innerStep = this._inner.next();
                if (!innerStep.done) return { value: innerStep.value, done: false };
                this._inner = null;
              }
              step = this._src.next();
              if (step.done) return step;
              mapped = this._arg(step.value, this._n++);
              this._inner = toIterator(mapped);
              break;

            default:
              throw new TypeError('unknown iterator helper kind: ' + this._kind);
          }
        }
      };

      Wrapped.prototype.return = function (value) {
        if (this._inner && typeof this._inner.return === 'function') {
          return this._inner.return(value);
        }
        if (typeof this._src.return === 'function') return this._src.return(value);
        return { value: value, done: true };
      };

      /* ── 中间操作 ── */
      function makeLazy(kind, arg) {
        return new Wrapped(this, kind, arg);
      }
      def(IteratorPrototype, 'map', function (mapper) { return makeLazy.call(this, 'map', mapper); });
      def(IteratorPrototype, 'filter', function (predicate) { return makeLazy.call(this, 'filter', predicate); });
      def(IteratorPrototype, 'take', function (limit) { return makeLazy.call(this, 'take', limit); });
      def(IteratorPrototype, 'drop', function (limit) { return makeLazy.call(this, 'drop', limit); });
      def(IteratorPrototype, 'flatMap', function (mapper) { return makeLazy.call(this, 'flatMap', mapper); });

      /* ── 终止操作（提案常用子集） ── */
      def(IteratorPrototype, 'toArray', function toArray() {
        var out = [];
        var step;
        while (!(step = this.next()).done) out.push(step.value);
        return out;
      });

      def(IteratorPrototype, 'forEach', function forEach(fn) {
        var n = 0;
        var step;
        while (!(step = this.next()).done) fn(step.value, n++);
        return undefined;
      });

      def(IteratorPrototype, 'reduce', function reduce(reducer, initialValue) {
        var acc = initialValue;
        var hasInit = arguments.length >= 2;
        var step;
        while (!(step = this.next()).done) {
          if (!hasInit) { acc = step.value; hasInit = true; }
          else { acc = reducer(acc, step.value); }
        }
        if (!hasInit) throw new TypeError('Reduce of empty iterator with no initial value');
        return acc;
      });

      def(IteratorPrototype, 'some', function some(predicate) {
        var n = 0;
        var step;
        while (!(step = this.next()).done) {
          if (predicate(step.value, n++)) return true;
        }
        return false;
      });

      def(IteratorPrototype, 'every', function every(predicate) {
        var n = 0;
        var step;
        while (!(step = this.next()).done) {
          if (!predicate(step.value, n++)) return false;
        }
        return true;
      });

      def(IteratorPrototype, 'find', function find(predicate) {
        var n = 0;
        var step;
        while (!(step = this.next()).done) {
          if (predicate(step.value, n++)) return step.value;
        }
        return undefined;
      });

      def(IteratorPrototype, 'includes', function includes(search) {
        var step;
        while (!(step = this.next()).done) {
          if (step.value === search || (step.value !== step.value && search !== search)) return true;
        }
        return false;
      });

      /* 构造器：Iterator 不可直接 new/调用，仅承载 prototype 与静态 from */
      function IteratorConstructor() {
        throw new TypeError('Iterator constructor cannot be invoked directly');
      }
      IteratorConstructor.prototype = IteratorPrototype;
      def(IteratorPrototype, 'constructor', IteratorConstructor);

      def(IteratorConstructor, 'from', function from(value) {
        var it = toIterator(value);
        if (IteratorPrototype.isPrototypeOf(it)) return it;
        return new Wrapped(it, 'raw');
      });

      def(G, 'Iterator', IteratorConstructor);

      /*
       * 关键：让内置迭代器（Array/Set/Map/String/TypedArray）与 Generator 的原型链
       * 经过我们的 IteratorPrototype，这样 dsh 插件自行挂的
       * Iterator.prototype.join 等扩展才能被所有迭代器实例解析到。
       * V8 部分版本中这些原型不可变原型链，失败则静默跳过（Wrappers 仍可经
       * Iterator.from 得到完整能力）。
       */
      var builtinProtos = [];
      function remember(p) {
        if (p && builtinProtos.indexOf(p) === -1) builtinProtos.push(p);
      }
      try { remember(Object.getPrototypeOf([].values())); } catch (e) {}
      try { remember(Object.getPrototypeOf(new Set().values())); } catch (e) {}
      try { remember(Object.getPrototypeOf(new Map().entries())); } catch (e) {}
      try { remember(Object.getPrototypeOf(''[Symbol.iterator]())); } catch (e) {}
      try { remember(Object.getPrototypeOf(new Uint8Array(0).values())); } catch (e) {}
      try {
        remember(Object.getPrototypeOf(function* () {}.prototype)); /* Generator.prototype */
      } catch (e) {}

      builtinProtos.forEach(function (p) {
        try {
          if (p !== IteratorPrototype && Object.getPrototypeOf(p) !== IteratorPrototype) {
            Object.setPrototypeOf(p, IteratorPrototype);
          }
        } catch (e) {}
      });
    }
  }

  /* 路径 1：preload 同世界直接执行（contextIsolation 关闭时即页面主世界） */
  try {
    applyPolyfills();
  } catch (e) {
    try { console.warn('[dsh-guest-polyfill] direct apply failed:', e); } catch (ignore) {}
  }

  /* 路径 2：注入内联 classic script 到页面主世界（contextIsolation 开启时的兜底）。
   * 注意：Electron preload 执行于 document_start，此刻 documentElement 尚不存在；
   * 而 dsh 入口是需网络加载的 deferred ES module，解析/取模块期间事件循环必然
   * 让出，因此 0ms 轮询注入的 classic script 必定先于模块 bundle 执行。 */
  try {
    var source = ';(' + applyPolyfills.toString() + ')();';
    var injected = false;
    function injectNow() {
      var host = document.head || document.documentElement;
      if (!host || injected) return !!host && injected;
      var s = document.createElement('script');
      s.textContent = source;
      s.setAttribute('data-dsh-polyfill', '1');
      host.appendChild(s);
      if (s.parentNode) s.parentNode.removeChild(s);
      injected = true;
      return true;
    }
    if (!injectNow()) {
      /* preload 任务尾部微任务先试一次，再用 0ms 定时器密集轮询 */
      var p = Promise.resolve();
      if (typeof p.finally === 'function') {
        p.finally(function () { try { injectNow(); } catch (e) {} });
      }
      var tries = 0;
      var timer = setInterval(function () {
        if (injectNow() || ++tries >= 100) clearInterval(timer);
      }, 0);
    }
  } catch (e) {
    try { console.warn('[dsh-guest-polyfill] inline inject failed:', e); } catch (ignore) {}
  }
})();
