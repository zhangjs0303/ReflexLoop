# ReflexLoop

**看另一个 Agent 点过一次，下一次图标换了位置，还能找到它吗？**

ReflexLoop 从点击前后的截图和实际落点学习。它先在新画面里预测位置，再和操作者后来的点击核对。无需提前标框。两个候选仍无法区分时，它放弃预测。

**2.0.1 preview** · Learn visual targets from observed clicks. The observer returns a position or abstains. It never sends input. [English guide](docs/motor.md#english)

## 先跑一次，不用录屏

在仓库根目录运行。需要 Python 3.10+，下列命令会安装 NumPy 和 OpenCV，详见[依赖与体积](docs/motor.md#按需安装)。离线例子不需要 Mac、模型账号或桌面权限。

```sh
python3 -m venv .venv
. .venv/bin/activate
python -m pip install '.[motor]'
reflexloop motor demo
```

查看输出里的 `shifted` 和 `ambiguous`。图标移位时，前者给出新位置。两个图标连周边都一样时，后者返回 `abstain`。这个例子用脚本提供独立验收，单纯旁观只能得到供对照的 `shadow` 预测。

## 接入自己的 Agent

| 场景 | 从这里开始 |
| --- | --- |
| 能拿到截图和真实点击 | [Python 接口](docs/motor.md) 或 [Node 与 Playwright](docs/agent-link.md) |
| 无法改 Agent 代码，想从 Mac 窗口观察 | [单窗口旁观](docs/window-observer.md)，需要 Swift、屏幕录制和输入监控 |

**能复现什么？** 合成窗口验证了图标换位、重复候选和整页切换。真实游戏的可靠性、在线模型用时和回本速度仍未验证。[查看证据与失败案例](docs/evidence.md)

[贡献与测试](CONTRIBUTING.md) · [旧接口和历史演示](docs/legacy.md)

## License

[MITNC-1.0](LICENSE) 限制部分主体使用，包括 Anthropic。使用和再分发前请阅读完整条款。这是带使用限制的源码许可。

#KeepAIResearchOpen
