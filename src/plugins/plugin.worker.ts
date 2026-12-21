import variant from '@jitl/quickjs-singlefile-browser-release-sync'
import { newQuickJSWASMModuleFromVariant, shouldInterruptAfterDeadline } from 'quickjs-emscripten-core'
import type { PluginCanvas } from './canvasPlugins'

// Only plain canvas data crosses into the VM. Plugin code has no browser globals or host callbacks.
self.onmessage = async ({ data }: MessageEvent<{ source: string; canvas?: PluginCanvas }>) => {
  try {
    const engine = await newQuickJSWASMModuleFromVariant(variant)
    const vm = engine.newContext()
    try {
      vm.runtime.setMemoryLimit(24 * 1024 * 1024)
      vm.runtime.setMaxStackSize(256 * 1024)
      vm.runtime.setInterruptHandler(shouldInterruptAfterDeadline(Date.now() + 1000))
      // Compile in QuickJS as a separate function. Only the registration callback is in scope.
      const source = JSON.stringify('"use strict";\n' + data.source)
      const script = `
        "use strict";
        (() => {
          const stringify = JSON.stringify;
          let registered, count = 0;
          function definePlugin(plugin) {
            if (++count !== 1) throw new Error("一个文件只能注册一个插件。");
            if (!plugin || typeof plugin.run !== "function") throw new Error("插件缺少 run(canvas) 方法。");
            registered = plugin;
          }
          Function("definePlugin", ${source})(definePlugin);
          if (count > 1) throw new Error("一个文件只能注册一个插件。");
          if (!registered) throw new Error("请用 definePlugin 注册画布插件。");
          return stringify(${data.canvas
            ? 'registered.run(' + JSON.stringify(data.canvas) + ')'
            : '{apiVersion: registered.apiVersion, id: registered.id, name: registered.name, version: registered.version, description: registered.description}'});
        })()
      `
      const result = vm.evalCode(script, 'plugin.canvas.js', { type: 'global' })
      if (result.error) {
        const message = vm.getProp(result.error, 'message').consume(handle => vm.getString(handle))
        result.error.dispose()
        throw new Error(message === 'interrupted' ? '插件运行超时。' : message || '插件执行失败。')
      }
      const json = result.value.consume(handle => vm.typeof(handle) === 'string' ? vm.getString(handle) : '')
      if (!json || json.length > 1024 * 1024) throw new Error('插件需返回有效结果，最大为 1 MB。')
      self.postMessage({ ok: true, value: JSON.parse(json) })
    } finally {
      vm.dispose()
    }
  } catch (error) {
    self.postMessage({ ok: false, error: error instanceof Error ? error.message.slice(0, 240) : '插件执行失败。' })
  }
}
