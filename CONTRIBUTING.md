# 从一个小改动开始 · Contributing

先确认 [许可条款](LICENSE) 适用于你的使用场景。主线只观察和预测。请使用合成用例，避免上传窗口截图、账号信息、记忆目录或模型响应。

## 找到要改的代码

| 症状 | 入口 | 对应检查 |
| --- | --- | --- |
| 目标不唯一、纹理太弱、换位后丢失 | [图像匹配](python/reflexloop/motor_vision.py) | [视觉用例](tests/motor/test_vision.py) |
| 预测过期、结果验收、记忆升级 | [MotorMemory](python/reflexloop/motor.py) | [端到端用例](tests/motor/test_integration.py) |
| 文件权限、旧格式、进程锁 | [本地存储](python/reflexloop/motor_store.py) | 同一组端到端用例 |
| Mac 看不到点击 | [采集](python/reflexloop/WindowObserver.swift) 和 [窗口适配](python/reflexloop/motor_window.py) | [合成管道](tests/motor/test_native_pipe.py) |
| Node 坐标换算、重复调用 | [Node 入口](node/motor.cjs) | [接口用例](tests/motor/node-link.cjs) |

`tools/cue-choice` 中有仍在安装包内的旧适配器。修改它们前先看[主题索引](tools/cue-choice/docs/README.md)。`sheet`、`tiles` 和 `media` 保存早期演示，不是 MotorMemory 的训练材料。

## 本地检查

命令从仓库根目录运行。在新虚拟环境里安装当前工作树。每次改完 Python 代码后重新安装，避免测到旧 wheel。基础 Python 检查不需要浏览器。Mac 特有检查使用合成事件，在其他系统会跳过。

```sh
python3 -m venv .venv
. .venv/bin/activate
python -m pip install '.[motor]'
python -IB -m unittest discover -s tests/motor
npm test
```

Node 测试需要 Node 20+，不需要安装 Playwright。改了分发文件或路径时还要重建软件包，在干净目录验证公开接口。

```sh
python -m pip install build 'hatchling>=1.27,<2'
python tests/installed/check.py
```

代码改动写一条短标题，一次只解决一个问题。说明如何复现、改了哪个判断条件、哪些反例仍要拒绝。新增行为要有通过和拒绝两种测试。改进速度时同时说明错误率和学习开销。请把真实模型调用、真实账户或桌面输入留在默认测试之外。

## English

Start with [the observer walkthrough](docs/motor.md#english). Install the current checkout before running the commands above. Keep public imports working and preserve existing memory files. Add a synthetic regression for the failure and another for a case where prediction must stop. Use a short, descriptive commit title and include the commands you ran. Never include private captures, credentials, traces or local memories. Review the [license](LICENSE) before contributing.
