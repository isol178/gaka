# Changelog

## 1.0.0 (2026-12-13)


### Features

* **dsl:** add JSON Schema for the brush-stroke DSL with validator ([40d4979](https://github.com/isol178/gaka/commit/40d4979f20a45d35768070bfa87383ba455a5483))
* **dsl:** add polygon regions for shapes a rectangle cannot follow ([efe1a16](https://github.com/isol178/gaka/commit/efe1a1616410d277f8e9a798db83f26d5b72f831))
* **dsl:** add polygon regions for shapes a rectangle cannot follow ([20371db](https://github.com/isol178/gaka/commit/20371dba5ad819a6b89e46b11352f5b23e37ab61))
* **evals:** add a low-cost live-haiku benchmark suite ([a7b9d52](https://github.com/isol178/gaka/commit/a7b9d525dbc2445aa6e367ef39ade9c19ed6ee0e))
* **evals:** add a low-cost live-haiku benchmark suite ([249c7df](https://github.com/isol178/gaka/commit/249c7df03b5f3ab92581624087a5db0569cdcf64))
* **evals:** add three-tier eval runner (deterministic, replay, live) ([a3cf165](https://github.com/isol178/gaka/commit/a3cf165a6d4e2d849a3911ad58c7918c71f39168))
* **harness:** add an auto mode with a budget, a target score and a check before large changes ([c554fcd](https://github.com/isol178/gaka/commit/c554fcde2e4dcd666ea6cea594adccaf6198d4a1))
* **harness:** add an optional Planner that fixes layers and completion criteria ([08969b8](https://github.com/isol178/gaka/commit/08969b8c5c2f37456b0fae200b46f3fd841f5a6d))
* **harness:** add an optional Planner that fixes layers and completion criteria ([3c5f1e1](https://github.com/isol178/gaka/commit/3c5f1e1e96d0dd827002e04a42dea7b1822a46cb))
* **harness:** add Google Gemini adapter via @google/genai ([861fb19](https://github.com/isol178/gaka/commit/861fb19c49455d62b190a120f4cd176ff94930f8))
* **harness:** add Painter-Critic loop, model adapters and capability profiles ([89702ea](https://github.com/isol178/gaka/commit/89702ea88acf30e226fea35fdb2fbad3e219d24b))
* **harness:** record every real run as a replay cassette ([7fa2630](https://github.com/isol178/gaka/commit/7fa2630d02cd0274d2b15b59d745569ab1675be3))
* **harness:** record every real run as a replay cassette ([d208004](https://github.com/isol178/gaka/commit/d2080045f2d04f06638ee80dd3480114f33af34c))
* **harness:** show progress while a painting is being made ([955fa6f](https://github.com/isol178/gaka/commit/955fa6f4dbed6d77b9f3c35a3c13a892798bd480))
* **harness:** show progress while a painting is being made ([9ca2926](https://github.com/isol178/gaka/commit/9ca2926edb371385250bb0e254c8e56a06118d0f))
* **harness:** stream the Painter's reply into the live preview ([c248681](https://github.com/isol178/gaka/commit/c24868195b071a399cb63ee9402d7918dbe16c14))
* **harness:** stream the Painter's reply into the live preview ([56ea061](https://github.com/isol178/gaka/commit/56ea06198086eda0b7f19cfab894089eada83f87))
* **harness:** use official SDKs for Anthropic and OpenAI ([868afca](https://github.com/isol178/gaka/commit/868afca8fe448d9365eb2fc36e571e0350b23b68))
* **harness:** watch a painting in the browser, op by op ([eedd7c3](https://github.com/isol178/gaka/commit/eedd7c347d601953de2373928ec2c6262cfcbf8e))
* **harness:** watch a painting in the browser, op by op ([f1ad715](https://github.com/isol178/gaka/commit/f1ad715c2d3cf477bfd55f812879b437884df23f))
* **harness:** write a recap.md for every run ([b8e7056](https://github.com/isol178/gaka/commit/b8e7056532a5503aae7100cff70032b2b7284366))
* **harness:** write a recap.md for every run ([cae35ed](https://github.com/isol178/gaka/commit/cae35ed31422148bfd99f75cc9d52b9877963319))
* **harness:** おまかせモード（予算・目標点・大きな変更の確認） ([f1db2c3](https://github.com/isol178/gaka/commit/f1db2c368d404c55d311cc312e4fcbb7dc9ea699))
* **observer:** add Python observer for metrics, thumbnails and crops ([26c58b5](https://github.com/isol178/gaka/commit/26c58b58774401dec9b4db73538b030835e24578))
* **renderer:** add deterministic Canvas 2D renderer with seeded PRNG ([e741ef0](https://github.com/isol178/gaka/commit/e741ef074da3bef0f7ba912c7f8c16fd410d39c0))


### Bug Fixes

* address review findings on the dev-environment PR ([c8c1b7e](https://github.com/isol178/gaka/commit/c8c1b7e2d8f2174e1d945370aa94dceb7b7ab547))
* **claude:** guard shell writes to baselines and secrets; tighten CI/CD ([90344bb](https://github.com/isol178/gaka/commit/90344bb0281bc40210c096711fc0e5b9d221ff3a))
* **dsl:** extract fenced JSON without a backtracking regex ([d854942](https://github.com/isol178/gaka/commit/d8549423892c34da7d6a339be6e6736b97da3f6b))
* **evals:** keep the report's leading metrics unchanged by listing planned last ([70eb310](https://github.com/isol178/gaka/commit/70eb31088dee7e56bf2b002adf86dc7777ecfec2))
* **harness:** escape backslashes in recap table cells ([fdec7c5](https://github.com/isol178/gaka/commit/fdec7c56852b6a4930b80db2a5a41b0079e171dc))
* **harness:** handle truncated and refused replies, create baseline dir ([b7ac376](https://github.com/isol178/gaka/commit/b7ac376685b2380a334674f604f71ba40ad2ac23))
* **harness:** resolve adapter config before the session starts ([a07f6a8](https://github.com/isol178/gaka/commit/a07f6a81548e703ceae2de471f1cad63950f753d))
