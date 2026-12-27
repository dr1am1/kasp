# KASP

KASP 是一个离线、确定性的付款提案审阅器和付款证据对账器。

它使用版本化的中性 JSON 文档，帮助用户检查：

- 用户政策与未批准付款草案之间是否存在本地冲突；
- 用户提供的获批条款或条款主张，是否能与 activity 记录进行有限对账；
- 输入是否完整、可比较、来源一致，或应该返回不可判定。

KASP 不是 Kite 官方产品，也不是 `kpass`、Skills、Passport 或链上结算
系统的适配器。

## 能做什么

### 审阅付款草案

```sh
kasp review --input <file> --format json
kasp review --input <file> --format markdown
```

`review` 比较用户 policy 和未批准 draft，检查：

- 单笔限额、总额限额、TTL 和精确金额；
- 付款来源及其证据；
- 目标版本、文档版本和数据来源；
- policy 信任状态、显式时间边界和未来证据；
- 能力约束的本地分类和未确认条件。

draft 永远不会被提升为获批基线。JSON 和 Markdown 使用同一个确定性
审阅投影，因此两种输出的状态和 findings 一致。

### 对账付款活动

```sh
kasp reconcile --input <file> --format json
```

`reconcile` 将 activity 页面与以下一种基线比较：

- `official_post_approval`：用户提供并标注为获批后的官方记录；
- `user_claim`：用户转录或用户声明；
- `none`：没有可用获批基线。

它检查：

- 页码、缺页、重复页、乱序、截断和覆盖声明；
- 来源、脱敏状态、导出时间和未来页面；
- 重复 record ID、金额冲突和状态冲突；
- service、session、资产和时间窗口关联；
- 精确的单笔和总额限制；
- 付款来源和批准时间窗口。

当证据不足或互相矛盾时，结果是 `indeterminate`，不会静默通过。

### 校验合成 fixture

```sh
kasp validate-fixtures
```

该命令校验仓库内的合成 valid/invalid fixture 与 KASP schema。

## 不能做什么

KASP 有意不做以下事情：

- 不调用 Passport、`kpass`、`ksearch`、RPC 或任意 URL；
- 不读取凭据、token、密钥、session、`.env` 文件或账户数据；
- 不创建 session，不批准付款，不签名，不移动资金；
- 不生成 shell 命令，不调用语言模型，不读取当前系统时钟；
- 不验证用户身份、文件真实性、交易交付或链上终局；
- 不证明 provider 的覆盖声明是完整的；
- 不把 schema 校验通过当作 Passport 强制执行的证明；
- 不把 `user_claim` 当作官方授权；
- 不提供真实 `kpass`/Skills 兼容适配器；
- 不从 `ksearch` 获取当前 discovery 或 quote；
- 不发布 npm 包，也不连接真实账户或外部 Kite 服务。

这些限制意味着：KASP 报告的是“给定输入中可比较字段的结果”，不是账户
整体合规、付款授权或结算成功的判定。

## 怎么做的

### 严格输入

CLI 只接受一个显式本地输入文件。URL 形式路径、网络/UNC 路径、重复
选项、多余参数和未知选项都会被拒绝。

输入先经过有界严格 JSON 解析：

- 最大 128 KiB；
- 严格 UTF-8 和 JSON 语法；
- 拒绝重复 key；
- 限制嵌套深度、对象字段、数组项和字符串长度；
- 拒绝未知字段、不支持的版本和不安全数值。

CLI 请求使用两个中性版本：

- `kasp.cli-review.v1`
- `kasp.cli-reconcile.v1`

两个请求都要求显式 UTC `asOf` 和精确的
`expectedTargetVersion`。所有内嵌文档的 `dataOrigin` 必须与请求一致；
`derived` 不能隐藏合成数据或混合合成与非合成文档。

草案 adapter 版本固定为：

```text
adapterVersion:        0.1.0
sourceDocumentVersion: kasp.draft.v1
```

不支持的版本不会被猜测、升级或 best-effort 解析。

### 精确比较

金额使用十进制和原子金额的精确模型，不使用浮点数比较。时间必须是
显式 UTC 时间；未来证据、过期 policy、无效时间和不可比较的资产会被
保守降级。

对账先按来源和时间筛选可信记录，再按 record ID 分组。完全重复的记录
不会重复计费；同一 ID 的金额或状态冲突会被排除并标记为不可判定。
可信的明确超限不会被缺页、未来页或不可信重复记录掩盖。

### 确定性和隐私

报告会稳定排序 findings、限制和引用，并限制输出数量。报告不会回显
原始 record ID、金额、provider、URL、路径、凭据或任意任务文本。

输入错误写到 stderr，使用固定错误码和安全字段路径；成功报告使用固定
schema。命令运行时不访问网络、不读取凭据、不启动 subprocess，也不写入
consumer 目录。

## 怎么用

### 环境

- Node.js 22（`>=22 <23`）
- npm

安装依赖并构建：

```sh
npm ci
npm run build
```

### 运行示例

```sh
node dist/src/cli.js review \
  --input fixtures/cli/v1/review-input.json \
  --format json

node dist/src/cli.js review \
  --input fixtures/cli/v1/review-input.json \
  --format markdown

node dist/src/cli.js reconcile \
  --input fixtures/cli/v1/reconcile-input.json \
  --format json
```

也可以使用已安装的 `kasp` bin：

```sh
kasp review --input <file> --format json
kasp reconcile --input <file> --format json
```

### 退出码

`review`：

| 代码 | 含义 |
| ---: | --- |
| `0` | 已覆盖字段没有本地冲突 |
| `1` | 发现硬性本地冲突 |
| `2` | CLI、文件、schema、版本或请求输入不支持 |
| `3` | 证据不可判定、未验证或映射不足 |

`reconcile`：

| 代码 | 含义 |
| ---: | --- |
| `0` | 已覆盖字段没有差异 |
| `1` | 发现已覆盖字段差异 |
| `2` | 输入不支持 |
| `3` | 证据不可判定或不足 |

### 合成演示

仓库内的 `fixtures/cli/v1/` 是合成数据，不代表真实账户或真实 Kite
服务。运行：

```sh
npm run demo
```

演示会：

- 构建 CLI；
- 运行 review JSON、review Markdown 和 reconcile JSON；
- 每个场景运行两次并比较字节级输出；
- 校验 JSON schema 和预期退出码；
- 将报告写入 gitignore 的 `reports/` 目录。

### 开发验证

```sh
npm run check
npm run demo
npm run smoke:pack
```

`npm run check` 执行类型检查、完整测试和全部 22 个 fixture 校验。

`npm run smoke:pack` 会在仓库外打包并安装 tarball，验证安装后的
`bin.kasp`、schema、fixture、review、reconcile、确定性输出、错误退出码
以及无网络/无 subprocess 运行。依赖准备阶段会使用隔离 npm cache 预热
依赖，运行阶段使用 `--offline`。

`.github/workflows/ci.yml` 在 push 和 pull request 上使用 Node 22 运行
`npm ci`、`npm run check`、`npm run demo` 和 `npm run smoke:pack`。

## 相关文档

- [CLI 契约](./docs/cli.md)
- [金额模型](./docs/money-model.md)
- [导入契约](./docs/import-contract.md)
- [审阅输出](./docs/review-output.md)
- [基线模型](./docs/baseline-model.md)
- [对账规则](./docs/reconcile.md)
- [运行时假设和止损路径](./docs/runtime-assumptions.md)

## 许可证

MIT，详见 [`LICENSE`](./LICENSE)。
