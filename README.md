# dsh-cad-gate — a verification gate beside dsh-cad

给 `dsh-cad`（DSH 内置 CAD）补"几何事实闸门"的 Host 插件。解决两类翻车：

1. **装配错位发现不了**——模型看着对，实际上两件互相嵌进去了；
2. **画出来的和设计意图偏差**——设计说"环"，画成了"小方形板"，无人发现。

## 四个工具

| 工具 | 作用 |
|---|---|
| `cadgate_list` | 列出工作区全部 CAD 文档（id / 名称 / 体数 / 更新时间） |
| `cadgate_spec` | 从建模文档的 op log 推导"规格表骨架"（外形、体积、壁厚、面型、孔位），供人填入设计值。**警告：用实测值填的表不能当闸门** |
| `cadgate_gate` | 全量闸门：规格比对（外形/体积/壁厚/孔位/面型，逐项 ±容差）+ op log 意图审计（圆柱当环、空壳/实心、爆炸图入稿、体量口径）+ BRep 有效性 |
| `cadgate_interfere` | 非破坏装配干涉检测：AABB 粗筛 → 逐对布尔交体积 > 0 判干涉。`{doc}` 或 `{step}` 二选一 |

## 判定口径

- 外形（bbox）±0.5 mm 或 ±1%；体积 ±2%；壁厚 ±0.2 mm；孔半径 ±0.5 mm、孔轴夹角 ±2°；
- 面型集合按"必须含"比对（多出的面型不报错）；
- 意图审计规则：`cylinder` 拉伸横放→查是否想画环；`revolve` 有凹口→查环口；`shell` 缺失→查薄壁意图；爆炸图 factor≠0 入稿提醒；`--spec` 缺失时只量不判；
- 命名审计：CAD 默认名（`naming-default`）与非中文名（`naming-not-chinese`）逐件报警告。

输出 pass / warn / fail 三态；插件只读，不修改任何文档。

## 安装

1. 把本仓库克隆到本地任意目录；
2. DSH 插件管理器安装该 bundle（本地目录 link 安装）；
3. 重启 DSH 后，`cadgate_list` / `cadgate_spec` / `cadgate_gate` / `cadgate_interfere` 四个工具注册进会话。

## CLI（不依赖会话工具，随时可用）

```powershell
node bin/cadgate.mjs list
node bin/cadgate.mjs spec "文档名" -o spec.json
node bin/cadgate.mjs gate "文档名" --spec spec.json --interfere --json
node bin/cadgate.mjs interfere --step 某.step
node bin/cadgate.mjs intent "文档名"
```

`DSH_WORKSPACE` 环境变量指定工作区根（默认当前目录）。

## 推荐用法

- 建模过程中：每完成一个部件/一组装配就跑一次 `cadgate_gate`（装配阶段至少跑 `cadgate_interfere`），有 Find 当场修，不带病往下画；
- 交付前：全量 `gate --interfere` + 命名审计，结论写进交付说明。

## 实测基线

100 体总装 STEP：BRep 100/100 有效，293 对候选布尔逐对验证，0 干涉，约 30 s（worker 线程跑，不阻塞会话）。
