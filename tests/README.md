# 测试说明

公开仓库只保留不调用真实大模型、不提交 ComfyUI 生成任务的回归测试。`*-smoke.js`
使用临时目录、模拟服务或静态数据，主要覆盖对话持久化、数据隔离、日志脱敏、GPU
节点路由、可配置评分阈值和安全边界。

运行全部持续集成检查：

```powershell
npm ci
npm run check
npm run test:security
npm run test:backend
npm run test:context-migration
npm run test:conversation-persistence
npm run test:diagnostics
npm run test:logs
npm run test:memory
npm run test:projects
npm run test:testing
npm run test:gpu-routing
npm run test:gpu-concurrency
npm run test:quality-thresholds
npm run test:maintenance
```

需要 API Key、私有素材、设计软件或真实 ComfyUI 模型的本机实验记录不属于公开测试集，
也不会随仓库或发行包上传。
