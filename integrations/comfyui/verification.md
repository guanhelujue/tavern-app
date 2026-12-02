# 本地图片接口验证记录

2026-10-24，RTX 4070 12GB，ComfyUI `127.0.0.1:8188`。

- 六条真实 GPU 路由全部通过：Qwen Image 2.1、MOSS、Z-Image 的文生图和图生图。输出均为指定的 768×1024。耗时依次为 Qwen 69/73 秒、MOSS 32/29 秒、Z-Image 14/14 秒；包含当次加载开销，不作为稳定性能基准。
- 所有画面都使用固定角色原图，未把上一张生成图继续作为下一张参考。样例只验证单人日常与出拳动作，复杂多人打斗与多参考显存开销尚未完成专项实测。
- Web 设置界面实际检查了默认 ComfyUI 地址、三种模型和可选鉴权设置。
- 最终 `src` 下 65 个 Vitest 文件、287 个用例通过；拼页节点五个 Python 用例通过；TypeScript、零警告 lint、Web 静态导出和 Android Hermes bundle 导出通过。未构建或安装新的 APK。

```powershell
# 单元测试不访问显卡
npm exec vitest -- run src --exclude '**/*.mjs'
npm exec tsc -- --noEmit
npm run lint

# 可选：约数分钟，执行六条本地图像路由
$env:COMFY_INTEGRATION='1'
npm exec vitest -- run scripts/comfyui-integration.test.ts
```

`npm test` 的默认全仓收集仍会把原有 Node `.mjs` 测试当作 Vitest 套件，报告 `No test suite found`；`tests/library.test.mjs` 的既有 fixture 还会先遇到“章节字段无效”。这些文件不属于本次图片改动，未修改。源代码下的 Vitest 套件、类型检查与 lint 单独运行通过。

真实输出及路由记录位于 `output/comfy-integration-20261024/`。
