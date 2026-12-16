import assert from 'node:assert/strict';
import test from 'node:test';
import { requestsCollaboration } from '../src/workflows/call-policy.mjs';

const cases = [
  [false, '帮我检查这个证明，独立复核一下。'],
  [false, '协作架构是什么？'],
  [false, '优化一下多伙伴调度设置'],
  [false, '我可以调用伙伴吗？'],
  [false, '为什么这次自动调用了 Claude？'],
  [false, '给协作架构加一个按钮'],
  [false, '我们一起看看这段证明'],
  [false, '这次我想自己做，不要叫 Sol'],
  [false, '帮我翻译：请调用伙伴一起做'],
  [false, '修复协作架构运行中的 bug'],
  [false, '请你自己独立检查一下'],
  [false, '请解释一下伙伴协作模式'],
  [false, 'ask a question about coding'],
  [false, 'Do not involve Sol. Work alone.'],
  [true, '你带sol实现一下'],
  [true, '找几个伙伴一起做'],
  [true, '请其他伙伴帮忙'],
  [true, '找个伙伴帮忙'],
  [true, '这次让 Claude 也来独立检查一下。'],
  [true, '自己选个协作架构执行'],
  [true, '请用「艾尔文和里维」来做'],
  [true, '让小蓝帮你检查', ['小蓝']],
  [true, '请叫小蓝来做', ['小蓝']],
  [true, '用伙计们！出动！帮忙'],
  [true, 'Please ask another companion to review this.'],
  [true, 'Bring in another agent to review.'],
  [true, '先走普通委派'],
  [false, '让我们好好聊聊是什么？'],
  [false, '不要调用 Sol，自己做'],
  [true, '请交给其他伙伴处理'],
  [true, '可以，就这么做吧，你带sol实现一下'],
  [true, '请调用伙伴 ChatGPT 的 Sol 档位去查资料', ['ChatGPT']],
  [true, 'Could you ask another agent to review this?'],
  [true, 'Please have another companion review the proof.'],
  [true, 'Delegate this to another companion.'],
  [true, 'Delegate work to Levi', ['levi']],
  [true, '选一套合适的协作架构执行'],
  [true, '请用“让我们好好聊聊”来做'],
  [true, '请把这段证明交给其他伙伴复核'],
  [true, 'Use "Scout, aim, fire!" to review the plan.'],
  [false, '让 Claude 的配置支持更多模型'],
  [false, 'Sol 和 Claude 哪个适合做代码审查'],
  [false, '修复调用伙伴的逻辑'],
  [false, 'Use Solstice to review this.'],
  [false, '例如，找个伙伴帮忙。'],
  [false, '帮我举个例子：\n找个伙伴帮忙。'],
  [false, '这个例子是「请调用伙伴一起做」。'],
  [false, '> 请调用伙伴一起做\n这句话怎么翻译？'],
  [false, '~~~text\nBring in another agent to review.\n~~~\n请解释上面的句子。'],
  [false, '\x60\x60\x60text\n请调用伙伴一起做\n\x60\x60\x60'],
  [false, '请分析 `请调用伙伴` 这条指令'],
  [false, '请用「请调用伙伴」作为按钮名'],
  [false, '请调用伙伴。不要叫 Sol。'],
  [false, '让其他伙伴先看一下，但不要调用任何伙伴。'],
  [true, '不用修改配置，找个伙伴检查一下。'],
  [true, '请自行选择合适的协作架构来完成'],
  [true, '你自己选人一起做'],
  [true, '请找几个伙伴一起做'],
  [true, '请多伙伴协作'],
  [true, '你可以自主选择协作架构去做'],
  [true, '请协作完成这个任务'],
  [true, '你带 Sol 实现一下'],
  [true, '带上 Sol 一起做'],
  [true, '请你自行选择伙伴或协作架构来做'],
  [true, '请调用协作架构一起完成'],
  [true, '你们互相检查一下'],
  [true, '请用你们互相检查一下来做'],
  [true, '请用艾尔文和里维来做'],
  [true, '调用其他伙伴一起做'],
  [true, '你自行挑选合适的伙伴来做'],
  [true, '让其他伙伴也参与'],
  [true, '请自行决定是否找伙伴帮忙'],
  [true, '你自己组织团队去做'],
  [false, '请你独立完成，不要调用任何其他伙伴。'],
  [false, '请介绍一下协作模式'],
  [false, '你可以自主选择协作架构吗'],
  [false, '你可以自主选择协作架构吗？'],
  [false, '你可以自主选择协作架构去做吗'],
  [false, '伙伴能自主选择协作架构吗'],
  [false, '我想知道怎么让你组织团队'],
  [false, '介绍一下协作模式：请协作完成这个任务'],
  [false, '「你们互相检查一下」'],
  [false, '请根据简历选人'],
  [false, '请协作完成这个任务，但不要带上 Sol。'],
  [false, '不要自行决定是否找伙伴帮忙'],
];

for (const [expected, input, names] of cases) {
  test(`${expected ? 'authorizes' : 'does not authorize'} ${JSON.stringify(input)}`, () => {
    assert.equal(requestsCollaboration(input, names), expected);
  });
}

test('matches configured companion, gear and architecture names literally', () => {
  const names = ['小蓝', 'Opus (CC)+', 'Peer [A]?', '评审.二组'];
  assert.equal(requestsCollaboration('让小蓝来检查'), false);
  assert.equal(requestsCollaboration('让小蓝组来检查', names), false);
  assert.equal(requestsCollaboration('请用「Opus (CC)+」档位复核', names), true);
  assert.equal(requestsCollaboration('请用 Opus CC 来复核', names), false);
  assert.equal(requestsCollaboration('Ask Peer [A]? to review this.', names), true);
  assert.equal(requestsCollaboration('用评审.二组执行', names), true);
  assert.equal(requestsCollaboration('使用「交叉复核」协作架构执行'), true);
  assert.equal(requestsCollaboration('启动协作架构「交叉复核」'), true);
  assert.equal(requestsCollaboration('使用「交叉复核」来做'), false);
  assert.equal(requestsCollaboration(null, names), false);
});
