# EmbodyRSI · 两个 Pi Coding Agent 与 ALFWorld 3D

在 A6000 执行

    cd /home/zqj/embodyrsi
    ./run.sh check       # TypeScript
    ./run.sh test        # 断网协议、工具和 Skill 加载测试
    ./run.sh offline     # 断网真实 Unity 高层导航并比较 RGB
    ./run.sh smoke       # 使用实际 vLLM 跑两步，独立的模式时间戳目录
    ./run.sh run         # 按 .env 运行

## 角色和交互

每回合各自调用 Pi Coding Agent SDK 0.73.1 的 createAgentSession。会话、提示、记忆、辅助代码和技能互相独立。两个实例串行访问同一个三维机器人。只有调度器能把 Task 最终确定的动作交给 Python 环境。

1. Task 查看首帧和任务，提出全局计划。CTA 审查，Task 可以根据建议修改。最终计划进入后续动作提示。
2. 双 Agent 模式下，CTA 审核初始计划，再按唤醒条件审核后续提议。CTA 调用 `review_action` 提交结果。`PASS` 直接采用原结果。收到建议时，调度器将建议、原提议、最新计划及当前观察写入 Task 的同一 Pi 会话并重新推理。Task 的新决定直接生效，允许维持原选择。每步只执行一次环境动作。
3. 训练回合结束后各自决定是否更新工作区。记忆和工具可按需修改。两者完成后原子替换组内 harness.json。评估允许回合内临时记忆，禁止创建持久工具，不写回训练检查点。模型权重保持不变。

## 三维动作工具与超时

Task 在 propose 和 decide 阶段通过 Pi Function Calling 提交动作。alfworld_action 的 command 始终使用固定的字符串定义。每步观测中的 commands 基于 ALFWorld OracleAgent 原生候选生成，使用下文的兼容性修复。commands 仅供参考。调度器保留 full 模式的 CTA 审核，最终 command 原样提交给 OracleAgent.step 一次。即使列表为空或命令不在列表中也会提交。每次提交计一个环境步，任务完成由 THOR 的 get_goal_satisfied() 判定。Task 和 CTA 在初始观察、决策、审核和复盘时可见 get_goal_conditions_met() 返回的当前满足数 goal_conditions_met 与总数 goal_conditions_total。计数可回退，不提供具体未满足条件或原因。每个动作必须包含非空 reason。CTA 没有动作工具。匹配的 Skill 必须先读取，策略是否适用由 Agent 独立判断。反思时 AGENTS.md 保留精简的通用原则，MEMORY.md 保存可迁移经验，不保留具体场景状态。

set_plan 用于初始规划和初次审核后的修订。propose 和 decide 通过独立的 update_plan 提交完整计划和非空 reason，再调用 alfworld_action。两种计划工具使用相同的 plan 结构（subgoals 数组、currentFocus 字符串、observedConstraints 数组）。原始 Goal 由环境提供。计划更新不计环境步数，提议时更新会在 CTA 被唤醒时传给它，最终决策时更新会传给后续步骤和复盘。每个任务的 TASK/PLAN.md 保存最新版本，events.jsonl 保存变更历史，history 可查。计划不进入 harness，任务级重试重新规划。旧实验默认使用原 runner 快照。

Task 初始 user 消息包含任务、首帧与规划指令。set_plan 保存计划，不计环境步数。之后由 Pi 从 tool 结果继续推理。alfworld_action 执行一次动作后返回 executed=true、success、feedback、errorMessage、held、commands、plan、won、done 和对应 RGB。执行失败也计一步。Full 模式下 CTA 提出建议时先返回 executed=false 和 advice，不消耗环境步数。Task 再次调用后直接执行。新观测和图片放在同一条 tool 消息中，目标服务须支持多模态工具结果。训练反思与独立 CTA 审查仍有自己的提示。重复或无效的辅助工具请求会让动作阶段切换为只允许动作工具。模型端需支持 tool_choice=required 和并行调用关闭。

Agent 推理与 Pi 压缩没有项目级 5 分钟倒计时。环境观测保留 180 秒等待限制。传输层和推理服务仍可能报告异常或超时。之前实验的 snapshot 是历史代码副本，旧版恢复脚本不会自动使用本次修改。

## 可编辑提示与工具

- prompts/task/system.md 和 prompts/cta/system.md 定义角色。同目录其他 Markdown 控制规划、审查、决策和反思。修改后重新启动，不需要重建镜像。
- history 支持按观察序号回看计划、每轮建议、原提议、最终执行、变化及结果。inspect_scene 取对应 RGB 和当时可用动作。
- 两个角色都使用 Pi 自带的 read、write、edit、bash、grep、find、ls。每次调用由容器中的受信任调度器启动对应角色的 chroot 子进程，降权至独立 UID，使用 seccomp 禁用网络 socket。两个根目录独立，工作目录为 /work。可运行 Python、Node.js 和 TypeScript。只有调度器访问 vLLM 和环境。工具子进程不加载 .env、项目目录、数据集或对方目录。
- 训练时每个角色可自行维护 AGENTS.md、记忆、多个 skills/<名称>/SKILL.md 和脚本。下一回合注入 AGENTS.md，Pi 原生加载器只扫描该角色自己的技能快照。SKILL.md 需带 YAML 头，name 与目录名一致，description 说明适用情境。Pi 在系统提示中列出名称、描述和沙箱路径，正文由模型按需 read。Task 与 CTA 可以有同名但不同内容的 Skill。events.jsonl 记录加载结果、诊断和工具调用。禁止自动执行工作区扩展。initial、next 为可读快照。harness.json 使用 base64 保存普通文件，跳过链接和特殊文件，单文件写入上限 16 MiB，每角色检查点上限 64 MiB。评估时允许临时修改，结束后丢弃。旧版 QuickJS 函数体仅迁移为源码，需改写为独立脚本才能运行。
- 用 ./batch.sh 启动 40 个 full 训练任务，每次独立启动容器并加载上一成功写入的检查点。固定镜像和源码副本，按序号 0 到 39，50 步、模型调用不限、单次审查。status.log 标记进程结束或错误，连续三次运行异常时停止。END 不代表环境任务成功，任务成功以 events.jsonl 末行 won 为准。

## 配置与结果

- 正式运行、smoke 和 offline 强制读取根目录 .env。TASK 和 CTA 的 MODEL、BASE_URL、API_KEY、THINKING 分别设置。默认均为 Qwen/Qwen3.5-9B 和 http://localhost:8000/v1，密钥为空。Pi 以 EMPTY 作 SDK 占位值。THINKING 对应 vLLM 的 enable_thinking，其他服务可删掉这行。需要支持流式 Chat Completions、图片和工具调用。
- MODE=fixed 只用初始 Task，evolving 只演化 Task，full 两角色共同练习，full_task 仅更新 Task，full_cta 仅更新 CTA，full_alternating 每 20 个训练任务交替更新，solo 在评估时移除 CTA 并复用 full 的 Task。SPLIT=train 练习，valid_seen 和 valid_unseen 冻结评估。Docker 单独运行时，EXPERIMENT 可指定已有源实验以读取 harness，输出自动写入新目录。
- 官方任务路径排序后用种子 42 打乱，排除切片和移动容器。START 从 0 开始，连续跑 EPISODES 个任务，重新运行需自行调整 START。使用官方目标判定。可交互动作借助可见物体类别、编号和属性，属于带交互提示的视觉实验。
- Task 和 CTA 的常规推理请求使用 MAX_OUTPUT_TOKENS=12288、TEMPERATURE=0.7、REPETITION_PENALTY=1.05。vLLM 按实际剩余上下文进一步收紧上限。若 length 截断且缺少有效结果，在同一会话重试一次，动作重试只提供 alfworld_action 工具。新实验的 CTA 在规划和动作审核阶段通过 review_action 提交，空白或截断时按后文的单次决策重试策略处理。思考、正文和工具调用共用该额度。Pi 自动压缩的内部摘要请求沿用 SDK 自身的摘要预算。
- MAX_STEPS 控制环境步数，MAX_CALLS 控制两者合计模型轮数，包含工具续答和反思。MAX_CALLS=unlimited 同时取消回合和单次提示的模型调用次数限制。配置正整数时单次提示最多 4 次调用，最后一次要求直接回答。当前默认每任务最多 50 步，模型调用不限次。两个 Pi 会话各自开启原生自动压缩。32,768 token 窗口下，超过 24,576 tokens 时触发，目标保留最近约 8,192 tokens 的原文，更早的历史生成摘要。原始消息和图片保存在各自的 sessions/，可用工具回查。events.jsonl 分角色保存 compaction_start、compaction_end，成功时 result.summary 是摘要。Pi 内部摘要请求独立于常规 Agent 调用，未计入 MAX_CALLS 和汇总 tokens。各组实际 token 数可能不同。
- runs/实验名/组名/ 中每次运行独立保存 PNG、events.jsonl 和训练更新。correctionCandidate 仅标识干预后动作发生变化，不代表纠错有效。won 是目标是否达成。smoke 使用 full、train、2 步和 32 次调用上限，不覆盖正式策略。

## 环境和迁移

源码、prompts 和 .env 挂载只读，runs 可写。docker/ 保存依赖清单、构建材料和归档，Docker 系统管理实际镜像层。镜像含 Python 3.11、Node 22、TypeScript、Pi Coding Agent、QuickJS、ALFWorld 0.4.2、AI2-THOR 2.1.0、Unity、场景、Xvfb 和 Mesa。采用 CPU 软件渲染。正式运行和 smoke 通过 Linux host 网络调用已有 vLLM 服务。

用 ./run.sh build 构建基础镜像及 Oracle 扩展，或用 ./run.sh save 导出现有镜像。扩展仅跳过未使用的 MaskRCNN 模块的自动导入，保留原生 OracleAgent 实现。将 docker/embodyrsi-oracle.tar 和同名 .sha256、run.sh、code/、prompts/、.env.example 按原目录迁移到 Linux x86_64 Docker 主机。需要续跑则复制 runs/。在项目根目录执行

    cp -n .env.example .env
    chmod 600 .env
    ./run.sh load
    ./run.sh test
    ./run.sh offline

另行配置可达的视觉模型服务再执行 smoke。镜像不含项目源码、模型权重、推理服务、密钥或实验输出。重新构建需 docker/ 下的构建文件，运行 ./run.sh build 和 ./run.sh save。旧版归档 embodyrsi-thor.tar 不含新版 SDK。

## SwanLab 本地看板

镜像内 /opt/swan 为独立 Python 环境，含 SwanLab 0.10.6 和 dashboard。根目录 .env 中 SWANLAB_MODE=local 默认开启本地记录，disabled 关闭自动记录，SWANLAB_PROJECT=EmbodyRSI。正式 run 每个正常结束的任务后从轨迹重建本地曲线。记录失败不影响已保存的任务，下次会重建。smoke、offline 不计入。

    ./run.sh metrics-test
    ./run.sh metrics EXPERIMENT_NAME full
    ./run.sh dashboard EXPERIMENT_NAME full

metrics 可从已有轨迹重建，第四个参数可指定项目名。dashboard 只绑定服务器回环地址 5092。通过 SSH 本地端口转发查看。若已打开的看板仍显示旧快照，可重启 dashboard。当前明细位于 runs/<实验名>/metrics/<模式>/current/episodes.jsonl。每次发布替换派生快照，原始事件文件保留。

train 对应 train，valid 对应 valid_seen，test 对应 valid_unseen 未见场景代理评估，并非官方测试集。SPLIT 仍用原始名称。只记录实际执行的划分。CCI 的 eval_train.sh 在训练完成后自动评测 valid_unseen。各实验、模式、划分独立，按启动顺序统计。每次启动都计入分母，包括成功、失败、超步数、中断、异常退出和重试。仅将环境确认 won=true 的任务计入分子。未启动的排队任务不计。比较多个训练检查点时请使用独立实验目录。

每组只有 successes（累计成功任务数）和 success_rate（累计成功任务数除以已启动任务次数，范围 0 到 1）。横轴 step 是该组累计启动的任务次数，从 1 开始。train、valid、test 各自计数。原始轨迹留在本地。命令中的 EXPERIMENT_NAME 请换成实际实验目录名。

## SwanLab 云端运行

在 .env 设置 SWANLAB_MODE=online 和 SWANLAB_PROJECT=embodyrsi。密钥单独存于项目根目录 .secrets/swanlab.key，目录权限 700，文件权限 600。迁移到新主机时需单独配置。批处理将密钥文件只读挂载给容器，不复制进快照。local 和 disabled 不使用密钥。

本地和云端 SwanLab 的 experiment_name 使用 runs/ 下的当前目录名（含恢复后的 _retry_N）。云端 ID 单独生成，恢复时保持不变；若服务端保留旧名，日志会提示差异，cloud.json 记录 requested_name 与 display_name。每个实验目录的每种模式在 metrics/<模式>/cloud.json 保存 ID 和已提交进度。续跑使用相同 ID 和 resume=allow，新实验请使用新目录名。train、valid、test 共享该模式的 run，按独立指标前缀和各自的完成数绘制。云端上报在每个任务结束后进行，同时保留本地记录。新建的 CCI 在线实验会将任务进度和 episode 日志逐行同步到 SwanLab 终端，包括动作提议、理由和 THOR 反馈。自动评测沿用同一 Run。恢复时云端可能保留首次创建的名称，终端会打印实际的 _retry_N 目录。转发异常可查 swanlab-relay.log，历史终端日志不自动补传。旧实验继续使用原有快照。CCI 进度见 status.log，详细输出见 episode-*.log，自动评测的任务日志在 valid_unseen/ 下。连接异常时下次从尚未提交的位置重试。smoke、offline、metrics-test 和 metrics 命令不会上传。

批处理在容器启动前登记任务。每个任务退出时发布指标。如果整个进程被强制终止，下次同步会补记。若已停止且不打算续跑，可执行 ./run.sh metrics-sync EXPERIMENT_NAME full 补传。仅在任务停止后手动补传，避免把正在执行的任务提前记为未成功。

## 完整对话轨迹

每个任务的 TASK/trajectory.json 和 CTA/trajectory.json 分别保存该角色的一条连续轨迹。只创建实际启用的角色。顶层 tools 为完整函数定义，messages 从 system 开始，按发生顺序保存 user、assistant、tool。TASK 初始 user 和后续工具结果中的 commands、CTA 审核输入中的 available_commands 都是当前可选命令。图片路径相对于 JSON 文件。上下文压缩不会删除旧轮次，压缩请求和实际每次下发的工具子集可在 completions/ 里查看。每次 Pi 结束一轮推理和关闭会话时原子更新。

旧版 Fixed 实验若在实验目录提供由相同版本的 Pi、提示词和工具构造的 trajectory-template.json（tools 和仅含 system 的 messages），export_chat.py 会按该模板还原 TASK/trajectory.json。系统提示与工具是重建值，历史会话中的原始消息保留。无模板时仍输出 chat-*.json。

## Chat Completions 轨迹

新启动的任务按角色保存到任务目录下的 TASK/completions/ 或 CTA/completions/。每次 HTTP 调用一个编号 JSON，包括压缩、工具调用和重试。先看 phase、frame 和 status，再看 request.messages、request.tools、response.choices[0].message、finish_reason 和 response.usage。请求发出前先落盘，pending 表示仍在运行或被中断。回复从流式增量合并，服务没有返回的推理和用量无法补齐。图片在同目录的 images/ 下按内容去重，image_url.url 为相对路径，回放前需恢复为 data URL。不会保存 HTTP 请求头。消息正文可能含有敏感内容，请勿公开 runs/。

旧实验可以在项目根目录执行 python3 code/src/export_chat.py runs/实验名/fixed 。脚本将已可读的 Pi 会话转换为每角色 chat-*.json，包含 messages 及压缩记录。它是历史对话视图，无法还原每次调用的最终请求和工具参数表。运行中的容器可能暂时独占会话目录，可在任务结束后再次执行。

### ALFWorld 原生命令与失败反馈

新任务启动时，alfworld_parser.py 在当前 Python 进程内检测原生名称解析问题，保留 sofa 1 的词尾和 sliced-apple 1 等名称中的连字符，忽略空场景描述中的 nothing。原生解析器把 help 识别为 PASS 时，候选列表不展示 help。

手持 Knife 或 ButterKnife 时，按当前观察中的可切物品和手持工具的实际编号生成 slice 候选。切片成功后从当前帧刷新物品编号，不调用额外环境动作。其他候选沿用原生顺序。修复随代码快照保存，不修改已安装的 ALFWorld 或旧实验快照。

程序不校验候选列表、不改写命令、不自动靠近或恢复站位、不补做动作或重试。原生控制器自行解析命令，一个高层命令可能包含多个 THOR 操作。ThorOracleAgent 在生成候选时将放置模板改为解析器支持的 put … in/on …，保留原物品、目标、编号与列表顺序。若模型自行提交 move … to …，该命令仍原样交给原生 step。

当原始反馈为 Nothing happens.，工具保留 feedback、最新 commands 和图像，返回 executed=true、success=false，在 errorMessage 中保留本次 THOR 错误（如有）并提示从最新列表选择一个正确动作重新提交。后续选择由 Agent 决定。success 仅表示控制器反馈未报告上述失败或空反馈，任务是否完成看 won。旧实验默认沿用已有 runner 快照。

    python code/src/alfworld_parser_test.py
    python code/src/oracle_adapter_test.py

## CCI 任务级恢复与实验并行

在已配置 EmbodyRSI 运行环境的 CCI 中使用以下入口。每个实验串行处理自己的任务，不同实验使用独立的临时 Boxes、UID 和 Xvfb，共享 vLLM。保持同一个 AFS 挂载、模型和运行环境。不要在两台 CCI 同时恢复同一个实验。

```bash
./eval_train.sh full
./eval_train.sh full_task
./eval_train.sh full_cta
./eval_train.sh full_alternating
./eval_train.sh evolving
./eval_seen.sh full <训练实验目录名>
./eval_unseen.sh fixed
./resume.sh <runs下的目录名> --dry-run
./resume.sh <runs下的目录名>
```

A6000 在宿主机执行相同的 `./eval_train.sh full`，也可显式使用 `./eval_train_a6000.sh full`。请先手动启动 vLLM，并检查 .env 中两个 Agent 的地址。没有 CCI 启动环境且能使用 Docker 时，训练与独立测试脚本会用本地 `embodyrsi:oracle` 镜像启动一个临时容器，通过 host 网络访问推理服务。代码、配置和指定的检查点只读挂载，结果保存在宿主机 runs/ 下。容器退出后自动移除。独立测试用 `./eval_unseen.sh fixed` 或 `./eval_unseen.sh full 训练实验目录名`，也可显式使用 `./eval_unseen_a6000.sh`。测试覆盖全部 valid_unseen 任务，冻结演进，结果写入独立的 `runs/test_<模式>_<时间戳>/`。valid_seen 和恢复脚本仍使用 CCI 环境。

训练的每类任务数在 .env 中设置为 TRAIN_TASKS_PER_TYPE=20，也可用 ./eval_train.sh full --per-type 10 临时覆盖。参数为正整数，每类取 min(配额, 该类全部 trial 数)，默认 7 类共 140 个。./eval_train.sh --dry-run full 可预览数量。独立评测与训练后的 valid_unseen 均使用完整划分。

抽样固定种子 42，每轮每个尚有配额的类别各取一个，打乱轮内顺序。优先覆盖新场景、该类较少访问的场景和目标物体，再平衡场景与容器。每种任务、物体、容器和场景组合先取一个 trial，组合耗尽后再从剩余 trial 取样。同一数据版本和配额下，各模式共用相同顺序。增加配额时保留原序列前缀。恢复以已保存的 tasks.json 为准。

新建的 ./eval_train.sh 实验在全部训练任务提交后自动跑一次完整 valid_unseen，沿用原模式、同一实验目录和同一个 SwanLab run。双 Agent 模式和 evolving 使用训练最后提交的 Harness，fixed 使用初始配置，solo 使用指定的训练检查点。评测阶段冻结演进。train 和 test 的 successes、success_rate 分别按各自启动的任务次数计数。./eval_seen.sh 和 ./eval_unseen.sh 仍可单独启动。

训练进度保存在 state.json，评测清单、进度和日志保存在 valid_unseen/ 下。两个阶段的轨迹按 split 区分。任一阶段中断都使用 ./resume.sh <当前目录名> 恢复，评测中断时直接从未提交的评测任务继续。旧快照按其原始流程恢复。

新实验统一命名为 `runs/<划分>_<模式>_<UTC时间戳>`。train、valid_seen、valid_unseen 分别使用 train、valid、test 前缀，例如 `train_full_20261210T113342Z`、`valid_evolving_20261210T113342Z`、`test_fixed_20261210T113342Z`。训练后自动评测沿用 train 目录。CCI 数据集划分记录在 `config.json` 的 `settings.SPLIT`。同划分同模式并发启动遇到同秒占用时等待下一秒。

新实验通过 `resume.sh` 续跑未完成的任务时，原目录整体改名为 `train_full_20261210T113342Z_retry_1`，再次恢复为 `train_full_20261210T113342Z_retry_2`。后续恢复和引用 harness 时使用最新目录名。预览、已完成实验的指标补传和旧版目录沿用原路径。单个任务的重试日志按 `episode-17_retry_1.log` 编号，自动重试只递增任务日志编号。

新实验的 runner/ 保存源代码、提示词和启动器，config.json 保存非密钥设置、清单校验值和 SwanLab ID。恢复前准备好原来的模型和项目 .env、.secrets/swanlab.key。只恢复自己信任的实验，恢复时会执行其中的代码。请使用启动器输出的目录名。

state.json 的 next 为下一任务的零基索引。每轮保存结果和训练快照后原子更新进度，正常失败也算完成。异常退出会暂停批次。重新运行 resume.sh 从最近提交的 updated.json 或初始副本重建工作区，丢弃未提交更新，重跑中断任务。重试单独保存日志，所有已启动尝试计入分母。最后一轮已提交但上报中断时，恢复只补指标。运行 tests/cci_resume.sh 可在独立临时目录模拟进程退出和恢复，使用真实沙箱，无需模型。

旧实验缺少快照。先确认原进程已退出，再用 ./resume.sh <目录名> --adopt-current --dry-run 查看恢复索引。接受当前代码、提示词和配置后去掉 --dry-run 执行一次，之后使用普通恢复命令。旧实验必须保留原 tasks.json、历史任务目录和在线指标记录。恢复训练不会还原任务内模型上下文或仿真器状态。

### 双 Agent 的审核、复盘和演进

| 训练命令 | 参与决策 | 可以更新 Harness |
|---|---|---|
| `./eval_train.sh full` | TASK、CTA | 两者 |
| `./eval_train.sh full_task` | TASK、CTA | TASK |
| `./eval_train.sh full_cta` | TASK、CTA | CTA |
| `./eval_train.sh full_alternating` | TASK、CTA | 索引 0–19 更新 TASK，20–39 更新 CTA，之后重复 |
| `./eval_train.sh evolving` | TASK | TASK |
| `./eval_train.sh fixed` | TASK | 无 |

交替轮次由清单索引计算，恢复和任务重试沿用相同分工。默认 140 个训练任务分成 7 组，TASK 占 80 个，CTA 占 60 个。冻结角色仍可读取自己的经验，在工作区的临时修改不会写进下一任务。独立评测和训练后自动进行的 valid_unseen 全部冻结，后者仍复用训练的 SwanLab Run。可以用 `./eval_seen.sh full_task <训练目录名>` 或 `./eval_unseen.sh full <训练目录名>` 评估双角色检查点。旧实验普通恢复使用启动快照，旧版显式修复仍使用原文本审核方式。

CTA 收到 task、current_state、executed_count、executed_history、available_commands、pending_proposal 和 global_plan。执行记录只包含环境实际执行的命令和各自结果，初始观察不算一步。每次计划与动作审核都用 review_action 提交一次。通过 .env 中的 CTA_REVIEW_MODE 选择策略，CCI 新实验会将策略写入 config.json，恢复沿用快照。单 Agent 模式不启用审核。

- `always` 每步审核首次提议，显示最近 8 步，通过时只填 `{"decision":"PASS"}`。
- `adaptive` 为新双 Agent 实验的默认值。初始计划和后续每次审核都必须设置 watch。通过时例如 `{"decision":"PASS","watch":{"after_steps":5,"consecutive_failures":2}}`。执行 5 步或连续失败 2 次后，CTA 在下一条提议执行前被唤醒。若任务已结束则跳过审核。每次提交都会替换所有条件并重置计数。空对象 `{}` 表示本任务不再审核动作。若模型未能提交有效结果，沿用原计划或原提议，下次提议重新尝试审核。

正整数条件包括 after_steps（步数）、consecutive_failures（连续失败）、repeated_action（连续相同命令）、no_progress（连续未增加已满足条件数）。布尔条件包括 progress_regression（进度下降）、progress_change（进度变化）、inventory_change（手持物变化）、plan_change（计划发生修改）。任意条件满足时合并为一次审核。只有环境真正执行的动作参与计数。计划修改可在下次提议时单独唤醒 CTA。初始计划设置 after_steps=1 时，先执行一步再审核第二步。

自适应审核输入中，wakeup 说明上次审核位置、经过步数、原条件和触发原因。executed_history 包含上次审核以来的每一步，超过 8 步时缩短反馈和错误文本。可用 history 和 inspect_scene 查阅完整记录及图片。以下为 adaptive 建议示例，always 模式省略 watch。

```json
{"decision":"SUGGEST","problem":"Missing wash step","evidence":"The object was picked up and has not been washed.","suggestion":"Wash it at the sink before placement.","watch":{"inventory_change":true,"no_progress":4}}
```

TASK 收到建议后重新决策，仍可保留原动作。每个完成的双角色任务目录下的 interventions.json 按步记录原命令、审核、最终动作、目标进度、动作结果、后续连续相同行为次数及任务结果。SLEEP 表示本步未调用 CTA，PASS 表示已审且通过，UNAVAILABLE 表示审核失败后沿用提议。subsequent_outcome 统计本次审核后直至下次审核前或任务结束的实际结果，包含本步。训练中 CTA 通过复盘自主调整 AGENTS.md、MEMORY.md、Skills 或工具里的监控经验。每个新任务独立设置 watch，冻结评测也能调整本任务的唤醒条件，但不写回经验。CTA 反思收到按步压缩的记录，完整建议和反馈可用 history(index=步号) 查看。动作变化和进度变化都不能证明因果关系。

每个可更新的角色收到本任务成功读取的 Skill 列表。每 20 个训练任务，在常规反思中提醒当前可更新角色检查重复、冲突和过时的 Skill，自主决定合并、修改或淘汰。skillUsage 随角色检查点记录当前版本在可更新任务中被读取的任务数及其中的成功数，同一步骤多次读取不会重复计算。正文修改或移除后清除旧版本计数。技能读取不表示实际采纳。events.jsonl 的 skill_changes 记录新增、修改和移除的 SKILL.md。没有额外评测门槛或基于成绩的回滚。

`bash tests/cci_evolution.sh` 在隔离目录验证三种分工、临时写入、反思和冻结评测。使用模拟模型与环境，不上传指标。

### Skill 读取与旧实验恢复

TASK 在制定和调整计划、提议动作、收到 CTA 建议后做最终决策前，CTA 在评审计划或动作前，均须检查匹配的 Skill 并用 read 读取完整 SKILL.md。已读取且完整正文仍在上下文中时可复用。该要求由系统提示表达，匹配由模型判断。

新实验自动使用新提示。对兼容的旧训练快照，使用 `./resume.sh <运行目录名> --context-fix --skill-read` 在本次恢复中同时加载修复和新提示，保留原始快照。只使用 `--context-fix` 会保留原提示。

### 单次决策和任务异常恢复

- 模型截断、空答（允许空答的反思除外）、推理错误或缺少必要的工具提交时，在剩余调用预算内先正常重试一次，再临时关闭 Thinking 重试一次。下一轮恢复原配置。已有提交的动作不会因请求重试再次执行。
- CTA 仍未完成审核时，保留原计划或执行 Task 原提议。日志记录 `review_fallback`，不伪造 PASS。反思决策失败或工作区超限时只回退该角色的变更，保留任务结果。
- CCI 和 A6000 的 eval 入口对已进入场景的任务决策失败或 THOR 观测丢失重跑一次。两次失败后保存 failure.json，沿用上一个已提交的 Harness，继续下一任务。每次已启动的尝试仍分别计入分母。连续三个任务均耗尽重试时停止，留在第三个任务。初始观测前 THOR 退出只重启一次，不能跳过。未知异常、人工中断、存储或检查点错误仍保留现场。
- 最终指标上传失败会提示 WARNING，保留本地记录。CCI 可用 resume.sh 重试同步。
- 新实验自动使用此逻辑。对兼容的旧 CCI 快照，每次恢复都使用 `./resume.sh 实验目录名 --resilience-fix`，可加 `--dry-run` 预检。仅在临时目录替换经版本校验的代码并记录补丁哈希，原快照不变。普通恢复仍使用实验启动时的版本。
