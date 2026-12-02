# 应用更新发布约定

手机端「设置 → 关于」会查询 `guanhelujue/tavern-app` 的 GitHub 正式 Release。当前仓库尚未公开 Release 时，界面会明确提示，不会把网络失败误报成“已是最新”。

发布新版本时：

1. 先同步 `app.json` 的 `expo.version`，并递增 Android `versionCode`。
2. 创建与版本一致的 tag，例如 `v1.1.0`，并发布正式 Release（不能是 draft 或 prerelease）。
3. 上传与构建变体对应的附件：`guanhelujue-full.apk` 或 `guanhelujue-standard.apk`。
4. APK 必须继续使用相同的 applicationId、签名密钥和兼容的安装渠道；更新服务只会选择当前变体的精确附件。

Android 端内置更新器（`expo-app-updater`）支持应用内下载安装包并校验 APK 签名一致性，随后调用系统安装程序完成升级（需要 `REQUEST_INSTALL_PACKAGES` 权限，仍由用户在系统弹窗确认，不会静默替换自身）。
