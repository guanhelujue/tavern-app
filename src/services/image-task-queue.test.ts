import { describe, expect, it, vi } from 'vitest';
import { createImageTaskQueue } from './image-task-queue';

describe('background image jobs', () => {
  it('keeps a candidate without a mounted consumer until it is accepted or discarded', async () => {
    const queue = createImageTaskQueue<string>();
    queue.start('book/character', '人物图', async (_signal, report) => {
      report('排队中');
      return 'candidate.png';
    });
    expect(() => queue.start('book/character', '重复', async () => '')).toThrow('已有生图任务');
    await vi.waitFor(() => expect(queue.getTask('book/character')).toMatchObject({ status: 'ready', result: 'candidate.png' }));
    queue.discard('book/character');
    expect(queue.getTask('book/character')).toBeUndefined();
  });

  it('ignores late progress and completion after a job was replaced', async () => {
    const queue = createImageTaskQueue<string>();
    let finish!: (image: string) => void;
    let oldProgress!: (message: string) => void;
    let oldSignal!: AbortSignal;
    queue.start('map', '第一次', (signal, report) => {
      oldSignal = signal;
      oldProgress = report;
      return new Promise((resolve) => { finish = resolve; });
    });
    await Promise.resolve();
    queue.discard('map');
    expect(oldSignal.aborted).toBe(true);
    queue.start('map', '第二次', async () => 'new.png');
    oldProgress('迟到的进度');
    finish('old.png');
    await vi.waitFor(() => expect(queue.getTask('map')?.result).toBe('new.png'));
    queue.discard('map');
  });

  it('pauses a job while retaining its queue entry for a later resume', async () => {
    const queue = createImageTaskQueue<string>();
    let resolve!: (value: string) => void;
    let lateProgress!: (message: string) => void;
    queue.start('scene', '场景图片', (signal, progress) => new Promise<string>((finish) => {
      resolve = finish;
      lateProgress = progress;
      signal.addEventListener('abort', () => undefined);
    }));
    await Promise.resolve();
    expect(queue.pause('scene')).toBe(true);
    lateProgress('late progress');
    expect(queue.getTask('scene')).toMatchObject({ status: 'failed', error: '任务已暂停，检查点已保留，可继续生成。' });
    resolve('late result');
    await Promise.resolve();
    expect(queue.getTask('scene')).toMatchObject({ status: 'failed' });
    await queue.discard('scene');
    expect(queue.getTask('scene')).toBeUndefined();
  });

  it('keeps an error with its target while other jobs finish', async () => {
    const queue = createImageTaskQueue<string>();
    queue.start('first', '一区', async () => { throw new Error('图像服务未启动'); });
    queue.start('second', '二区', async () => 'ok.png');
    await vi.waitFor(() => {
      expect(queue.getTask('first')).toMatchObject({ status: 'failed', error: '图像服务未启动' });
      expect(queue.getTask('second')?.result).toBe('ok.png');
    });
    queue.discard('first');
    queue.discard('second');
  });

  it('allows a failed edit job to be discarded and retried without touching the original candidate', async () => {
    const queue = createImageTaskQueue<string>();
    queue.start('map/clear-text', '清除地图文字', async () => { throw new Error('Gemini 暂时不可用'); });
    await vi.waitFor(() => expect(queue.getTask('map/clear-text')).toMatchObject({ status: 'failed' }));
    expect(queue.getTask('map/clear-text')?.error).toContain('Gemini');
    await queue.discard('map/clear-text');
    queue.start('map/clear-text', '清除地图文字', async () => 'clean-4k.png');
    await vi.waitFor(() => expect(queue.getTask('map/clear-text')).toMatchObject({ status: 'ready', result: 'clean-4k.png' }));
    await queue.discard('map/clear-text');
  });
});
