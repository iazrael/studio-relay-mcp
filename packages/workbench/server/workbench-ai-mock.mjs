import { randomUUID } from 'node:crypto';

// 纯内存假 Agent。测试可直接改变每轮的状态、回放页和完整回复。
export function createMockCloudCLI(combination) {
  const policy = { authenticated: true, isolated: true, exactModel: true, exactEffort: true,
    combinations: [combination], quotaState: 'available' };
  const calls = { submit: [], abort: [], cursors: [], approve: 0, generate: 0 };
  const runs = [];
  return {
    policy, calls, runs,
    capabilities: () => structuredClone(policy),
    async submit(input) {
      calls.submit.push(structuredClone(input));
      const sessionId = 'private-upstream-' + randomUUID();
      const runId = randomUUID();
      const { requestId, shotId, baseVersion } = input.message;
      const run = {
        sessionId, runId, page: { streamEpoch: 1, lastSeq: 0, events: [] },
        status: { state: 'running', runId }, result: null,
        finish(suggestions = ['近景', '中景', '远景'].map((frame, i) => ({
          id: String(i + 1), reason: '调整景别', generationCount: 1,
          changes: { prompt: input.message.prompt === frame ? frame + '构图' : frame },
        }))) {
          run.page = { streamEpoch: 1, lastSeq: 2, events: [{ seq: 1 }, { seq: 2 }] };
          run.status = { state: 'idle', runId };
          run.result = { runId, success: true, complete: true,
            reply: JSON.stringify({ requestId, shotId, baseVersion, suggestions }) };
        },
      };
      runs.push(run);
      return { sessionId, runId };
    },
    async events({ runId }, after) {
      calls.cursors.push(after);
      const { page } = runs.find(r => r.runId === runId);
      if (page.error) throw page.error;
      return structuredClone(page);
    },
    async status({ sessionId }) {
      return structuredClone(runs.find(r => r.sessionId === sessionId).status);
    },
    async result({ sessionId }) {
      return structuredClone(runs.find(r => r.sessionId === sessionId).result);
    },
    async abort({ sessionId }) {
      calls.abort.push(sessionId);
      return { aborted: true }; // 停止证据由测试单独设置在 status。
    },
  };
}

// Execution 仅用于独立回放，尾段永远不能作为完整建议。
export async function inspectMockExecution(task, { cancel = false } = {}) {
  let cursor = 0;
  const seen = new Set();
  do {
    if (seen.has(cursor)) return 'needs_review';
    seen.add(cursor);
    const page = await task.events(cursor);
    if (!page.hasMore) break;
    cursor = page.cursor;
  } while (true);
  let status = await task.status();
  if (status.state === 'waiting_approval') {
    if (status.approvalId && status.approvalId === task.approvalId) {
      await task.approval({ approvalId: status.approvalId, approved: false });
    }
    return 'waiting_approval';
  }
  if (cancel) {
    await task.cancel();
    status = await task.status();
    if (status.state === 'cancelled' && status.stopConfirmed === true) return 'cancelled';
  }
  return 'needs_review';
}
