'use strict';
const assert = require('node:assert/strict');
const { BACKENDS, suggestDoubt } = require('../src/engine/summarize');

const materials = {
  text: '预算为十五万元',
  context: '上线排期与预算',
  transcript: '[03:10] 李明：一期预算十五万元。\n[05:16] 张莉：二期暂按十四万元考虑。',
  screen: '【第 2 页】\n二期预算待核实',
  glossary: '张莉',
};
const first = { text: '预算为十五万元', source: '转写稿', evidence: '一期预算十五万元', reason: '发言中明确提到一期预算。', probability: 70 };
const second = { text: '二期预算待核实', source: '投屏', evidence: '二期预算待核实', reason: '投屏写明仍待核实。', probability: 20 };
const reply = (candidates) => JSON.stringify({ candidates });

async function main() {
  let answers = [];
  const promptLog = [];
  for (const id of ['mock-a', 'mock-b']) {
    BACKENDS[id] = { id, name: id, async ask(prompt, opts) {
      promptLog.push({ id, prompt, model: opts.model });
      return answers.shift();
    } };
  }
  const ask = (input = materials) => suggestDoubt({ ...input, backends: ['mock-a', 'mock-b'], models: { 'mock-b': '用户所选型号' } });
  try {
    answers = ['返回了无效 JSON', '说明\n```json\n' + reply([second, first, first, { ...first, evidence: '人工未提及的数字' }]) + '\n```'];
    const result = await ask();
    assert.equal(result.by, 'mock-b');
    assert.deepEqual(result.candidates, [first, second]);
    assert.equal(promptLog.at(-1).model, '用户所选型号');
    for (const value of [materials.text, materials.context, '一期预算十五万元', '第 2 页', materials.glossary]) {
      assert.ok(promptLog.at(-1).prompt.includes(value));
    }
    answers = [reply([{ ...first, text: '候选仍然（存疑）' }, { ...first, text: '改写\n整行' }, second])];
    assert.deepEqual((await ask()).candidates, [second]);

    // 引文只出现在问题、纪要上下文或名词表里时不能作为会议原话，错配来源也不能通过。
    answers = [reply([{ ...first, evidence: materials.context }, { ...first, evidence: '张莉', source: '投屏' }]), reply([])];
    assert.deepEqual(await ask(), { by: 'mock-b', candidates: [] });

    answers = [reply([{ ...first, probability: null }, { ...second, probability: 0 }])];
    assert.deepEqual((await ask()).candidates.map((item) => item.probability), [0, null]);
    answers = [reply([{ ...first, probability: 0.7 }, { ...second, probability: '20%' }])];
    assert.deepEqual((await ask()).candidates.map((item) => item.probability), [null, null]);
    answers = [reply([{ ...first, probability: 90 }, { ...second, probability: 50 }])];
    assert.deepEqual((await ask()).candidates.map((item) => item.probability), [null, null]);

    answers = [reply([null, { ...first, evidence: '。' }]), 'null'];
    await assert.rejects(ask(), /所有方式都失败/);
    const calls = promptLog.length;
    assert.deepEqual(await ask({ ...materials, transcript: '', screen: '' }), { by: '', candidates: [] });
    assert.deepEqual(await ask({ ...materials, transcript: null, screen: null }), { by: '', candidates: [] });
    assert.equal(promptLog.length, calls);
    console.log('存疑候选的引文校验、模型回退和概率处理全部通过');
  } finally {
    delete BACKENDS['mock-a'];
    delete BACKENDS['mock-b'];
  }
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
