# 识别评测

用来回答“这次改动让识别变准了还是变差了”。每个用例是一段录音 + 人工校对过的标准答案，跑一遍转写后打分。
背景和要验证的改进方向见 `docs/准确性调研.md`。

## 指标

| 指标 | 意思 |
|---|---|
| 错字率 | 只看文字：(错字 + 漏字 + 多字) / 标准答案字数。越低越好 |
| 带人错字率 | 每个人说的话各自拼起来再比（MeetEval 的 cpWER，中文按字算）。文字全对但分错了人，这一项也会变高。和错字率的差距 = 分错人造成的损失 |
| 人数 | 识别出几个人 / 实际几个人 |
| 专有名词 | 用例里列的专有名词，标准答案里出现几次、识别对了几次（多认出几次） |
| 速度 | 音频时长 / 用时 |

打分前两边做同样的整理：全角转半角、英文小写、中文数字按 `src/engine/itn.js` 转成阿拉伯数字、去掉标点和空格、去掉“嗯呃啊”等语气词。中文按字、英文按词、数字按位计。

## 文件放哪

录音和标准答案是真实会议的内容，**只放在不入库的 `data/eval/`**：

```
data/eval/
  cases.json          用例清单（格式见 eval/cases.example.json）
  refs/<id>.txt       标准答案
  refs/<id>.draft.txt 机器生成的草稿，待人工校对
  cache/<id>.wav      截取好的 16k 音频片段（自动生成）
  results/<名字>/     每次评测的结果：summary.json、<id>.json（识别结果）、<id>.错误.txt（逐处错误）
  history.tsv         每次评测的分数记录
```

## 怎么用

1. 在 `cases.json` 里加用例：录音路径，可选 `start`/`end`（秒）截取一段，可选 `terms` 专有名词。
2. 生成草稿：`node eval/draft.js <id>`。它用两个引擎各转一遍，说法不一样的地方标成【高精度|快速】。
3. 边听 `data/eval/cache/<id>.wav` 边改草稿（文件开头有说明），改完把文件名里的 `.draft` 去掉。
4. 跑评测：

```bash
node eval/run.js --tag 基线
```

5. 改了代码或模型后再跑一次，然后对比：

```bash
node eval/run.js --tag 新做法
```

```bash
node eval/run.js --compare 基线 新做法
```

其它参数：`--engine fast` 用快速引擎；`--hotwords` 把用例的专有名词当热词传入；`--only a,b` 只跑部分用例；`--rescore --tag X` 不重新识别、只重新打分。

`synthetic` 用例是 `test/make-sample.sh` 合成的三人会议，答案精确但合成声音识别偏差大，不计入合计，只当冒烟测试。

打分代码的自测：`node test/score.test.js`。
