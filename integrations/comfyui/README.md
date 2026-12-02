# 酒馆本地图片接口

酒馆的角色图片与地图等场景图片共用 `generateImage`。本地接口提供 Qwen Image 2.1、MOSS、Z-Image；存在参考图时自动选择图生图，否则选择文生图。默认模型为 Qwen Image 2.1。

## 本机网页自动启动

通过 `npm run web` 打开本机酒馆（通常为 `http://localhost:8081`），使用 `http://127.0.0.1:8188` 的本地图像模型时，点击生成会先检查 ComfyUI。未运行时自动隐藏启动秋叶环境，等待服务就绪后继续原来的请求；已运行时直接复用。设置 → 图像引擎也提供“检查并启动 ComfyUI”，只检查/启动服务，不提交图片任务。

启动参数由 `scripts/start-comfyui.ps1` 保存，包括 `--enable-cors-header <当前酒馆地址>`、`--listen 127.0.0.1`、端口和秋叶性能参数。默认秋叶路径为 `F:\ComfyUI-aki-v1.6\ComfyUI-aki-v1.6`，安装位置变化时修改脚本的 `ComfyRoot`、`Python` 默认值。

首次加入此功能后需重启酒馆的 Expo 开发服务以加载 `metro.config.js`。启动桥接仅接受同源、本机请求，固定执行上述脚本；手机、远程接口与纯静态部署不提供进程启动能力。停止等待不会关闭共享 ComfyUI，也不会继续提交本次生图请求。启动日志位于 `output/comfy-api-server/launcher.log`，ComfyUI 自身日志位于 `output/comfy-api-server/server.log`。

## 手机通过局域网生图

1. 手机连接电脑所在的局域网。在电脑运行 `ipconfig`，找到连接路由器的以太网或 Wi-Fi 网卡的 IPv4 地址。
2. 在酒馆项目目录运行以下命令，将示例 IP 替换为电脑的实际地址。服务会同时监听本机和这张网卡。

   ```powershell
   powershell -ExecutionPolicy Bypass -File .\scripts\start-comfyui.ps1 -Listen 192.168.1.20
   ```

   如果脚本提示已有实例只监听本机，等它的队列清空后，在同一命令末尾加 `-Restart`。
3. 用手机浏览器打开 `http://192.168.1.20:8188/system_stats`。出现包含 `comfyui_version` 的 JSON 即表示手机能连到电脑。若超时，检查 Windows 防火墙是否允许该网卡的本地子网访问 TCP 8188，以及手机是否连到了隔离设备的访客网络。
4. 在酒馆手机版进入「系统设置 → 图像引擎」，选「本地 ComfyUI」，将「图像 API Base URL」填为 `http://192.168.1.20:8188`，也可以粘贴上一步的状态页网址。点「测试连接」检查服务，再在「配置接口模型」中选择电脑已安装的模型。「生成测试图」会向此接口提交一次 512 × 512 的文生图任务，显示返回的图片和任务编号。
5. 打开角色立绘的「AI 生成」，输入提示词并生成，预览后点「使用这张图片」。手机负责提交和取回图片，排队和推理由电脑执行。

## 手动启动与节点更新

在本机安装参考图辅助节点并启动 API：

```powershell
powershell -ExecutionPolicy Bypass -File scripts/start-comfyui.ps1
```

需要加载更新后的辅助节点时再加 `-Restart`，脚本在确认队列为空后才重启指定实例，保留不同版本节点的备份。默认仅开放本机 API；需要手机连接时手动指定 `-Listen 0.0.0.0`，手机的 Base URL 使用电脑局域网 IP。模型文件沿用本机现有文件名，不下载新模型。

- `TavernFitReference`：按目标比例等比缩放并补边，避免把人脸拉宽或裁掉。Qwen 编码器 `resolution=0` 保留该精确尺寸；参考图比例与生成画幅由接口统一管理。
已提交任务编号和完成图片均存为检查点。停止等待不会中断别人的 ComfyUI 队列，再次打开任务可继续。

MOSS 和 Z-Image 目前使用普通单图 VAE 重绘，Qwen 使用原生视觉参考条件。三者共用接口，但身份保持能力存在实测差异。

调用方只需要传模型、提示词、尺寸和可选参考图，不需要处理 ComfyUI 节点编号：

```ts
const result = await generateImage({
  apiSettings: { baseUrl: 'http://127.0.0.1:8188', apiKey: '', protocol: 'comfyui', auth: 'none' },
  model: 'qwen-image-2.1', // 也可选 moss-image / z-image
  purpose: 'portrait', // scene / cover / background 同样走此入口
  prompt: 'The same person sitting on a wooden bench reading a book, realistic photography.',
  width: 768, height: 1024,
  referenceImageUri: character.portraitUri, // 省略或为空即文生图
});
// result.uri 为持久图片；mode、promptId、seed、width、height 可供记录。
```

Qwen 支持 `referenceImageUris` 多参考，当前上限四张；MOSS / Z-Image 只接受一张，多角色镜头会提示改用 Qwen。当前尺寸限制为边长 512–1536、32 的倍数、总像素不超过 1024²。

`workflows/` 按模型包含六份 API 图与对应 UI 图。API 图由生产构造函数导出，不能另改模板以期待应用自动同步。电脑的 ComfyUI 工作流目录中也添加了 `20_Tavern_文生图_API同款.json`、`21_Tavern_图生图_API同款.json`，保留原有文件。

应用入口：系统设置 → 图像引擎；角色图片 → AI 生成；小说知识库 → 山河舆图。图片模型独立选择，默认 Qwen。

验证命令和样例见 [verification.md](verification.md)。
