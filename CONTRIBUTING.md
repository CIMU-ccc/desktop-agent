# 参与贡献

提交代码前请先创建分支，并确保没有提交 API Key、剧本原文、生成资产、`workspace`、日志或本地模型文件。

基本验证：

```powershell
npm ci
npm run check
npm run test:security
npm run test:gpu-routing
npm run test:quality-thresholds
npm run test:maintenance
```

真实模型和 ComfyUI 测试会产生费用、占用 GPU，并可能包含商业素材，不属于默认 CI。只有在明确授权且使用隔离测试数据时才能运行带 `live` 的脚本。

安全问题请按 [SECURITY.md](SECURITY.md) 私下报告，不要在公开 Issue 中附加密钥或未脱敏数据。
