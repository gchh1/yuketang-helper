# 单条视频 2× 验证

在已安装 Node.js 20 或更高版本和 Microsoft Edge 的 Windows 上，在项目根目录执行：

```powershell
npm ci --prefix scripts/video-speed-check
npm start --prefix scripts/video-speed-check
```

在新打开的 Edge 窗口里登录长江雨课堂，打开一条「学习空间」视频，以 `1.00X` 开始播放，并保持窗口在前台。程序会悬停原生倍速按钮，点击菜单中的 `2.00X`，连续检查实际倍速，并对比视频推进的秒数和经过的时间。

终端显示验证结果后，可以关闭这个 Edge 窗口。每次运行只验证一条视频。窗口使用临时浏览器数据，登录状态不会保存供下次运行。
