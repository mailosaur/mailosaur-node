import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import MailosaurClient from '../src/mailosaur';
import type { HttpResponse } from '../src/request';

interface ScriptedResponse {
  statusCode: number;
  body: unknown;
  delayHeader?: string;
}

type Callback = (
  err: Error | null,
  response?: HttpResponse,
  body?: unknown
) => void;

const maxRequests = 20;
const serverId = 'abcd1234';
const criteria = { sentTo: 'someone@abcd1234.mailosaur.net' };
const imageBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

const empty: ScriptedResponse = { statusCode: 200, body: { items: [] } };
const match: ScriptedResponse = {
  statusCode: 200,
  body: { items: [{ id: 'match-id' }] },
};
const pending: ScriptedResponse = { statusCode: 202, body: Buffer.alloc(0) };
const ready: ScriptedResponse = { statusCode: 200, body: imageBytes };

const times = (response: ScriptedResponse, count: number) =>
  new Array<ScriptedResponse>(count).fill(response);

const withDelay = (
  response: ScriptedResponse,
  delayHeader: string
): ScriptedResponse => ({ ...response, delayHeader });

const scripted = (
  delayHeader: string | undefined,
  responses: ScriptedResponse[]
) => {
  let sent = 0;

  return (_path: string, _options: unknown, callback?: Callback) => {
    sent += 1;
    if (sent > maxRequests) {
      throw new Error(
        `Polling sent more than ${maxRequests} requests without stopping`
      );
    }

    const response = responses[Math.min(sent - 1, responses.length - 1)];
    const header = response.delayHeader ?? delayHeader;
    const headers = header === undefined ? {} : { 'x-ms-delay': header };
    callback?.(
      null,
      { statusCode: response.statusCode, headers, body: response.body },
      response.body
    );
  };
};

describe('polling', () => {
  let client: MailosaurClient;
  let waits: () => unknown[];

  const fakeSearchApi = (
    delayHeader: string | undefined,
    responses: ScriptedResponse[]
  ) =>
    vi
      .spyOn(client.request, 'post')
      .mockImplementation(scripted(delayHeader, responses));

  const fakePreviewApi = (
    delayHeader: string | undefined,
    responses: ScriptedResponse[]
  ) =>
    vi
      .spyOn(client.request, 'get')
      .mockImplementation(scripted(delayHeader, responses));

  beforeEach(() => {
    vi.useFakeTimers();
    const sleep = vi.spyOn(globalThis, 'setTimeout');
    waits = () => sleep.mock.calls.map(([, ms]) => ms);
    client = new MailosaurClient('test-key');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('search waits 1000 ms when there is no delay header', async () => {
    const requests = fakeSearchApi(undefined, [empty, match]);

    const result = client.messages.search(serverId, criteria, {
      timeout: 60000,
    });
    await vi.runAllTimersAsync();

    expect(waits()).toEqual([1000]);
    expect(requests).toHaveBeenCalledTimes(2);
    expect((await result).items?.map(item => item.id)).toEqual(['match-id']);
  });

  it('search waits a sub-second delay as given', async () => {
    const requests = fakeSearchApi('500', [empty, match]);

    const result = client.messages.search(serverId, criteria, {
      timeout: 60000,
    });
    await vi.runAllTimersAsync();

    expect(waits()).toEqual([500]);
    expect(requests).toHaveBeenCalledTimes(2);
    expect((await result).items?.map(item => item.id)).toEqual(['match-id']);
  });

  it('search waits a delay over one second as given', async () => {
    const requests = fakeSearchApi('1500', [empty, match]);

    const result = client.messages.search(serverId, criteria, {
      timeout: 60000,
    });
    await vi.runAllTimersAsync();

    expect(waits()).toEqual([1500]);
    expect(requests).toHaveBeenCalledTimes(2);
    expect((await result).items?.map(item => item.id)).toEqual(['match-id']);
  });

  it('search uses each listed delay in turn, then repeats the last', async () => {
    const requests = fakeSearchApi('1000,2000,3000', [
      ...times(empty, 4),
      match,
    ]);

    const result = client.messages.search(serverId, criteria, {
      timeout: 60000,
    });
    await vi.runAllTimersAsync();

    expect(waits()).toEqual([1000, 2000, 3000, 3000]);
    expect(requests).toHaveBeenCalledTimes(5);
    expect((await result).items?.map(item => item.id)).toEqual(['match-id']);
  });

  it('search stops before a wait that would pass the timeout', async () => {
    const requests = fakeSearchApi('1000,2000,3000', [empty]);

    const result = client.messages.search(serverId, criteria, {
      timeout: 5000,
      errorOnTimeout: false,
    });
    await vi.runAllTimersAsync();

    expect(waits()).toEqual([1000, 2000]);
    expect(requests).toHaveBeenCalledTimes(3);
    expect((await result).items).toEqual([]);
  });

  it('search throws a timeout error when nothing matches in time', async () => {
    const requests = fakeSearchApi('1000,2000,3000', [empty]);

    const result = client.messages.search(serverId, criteria, {
      timeout: 5000,
    });
    const rejection = expect(result).rejects.toMatchObject({
      errorType: 'search_timeout',
    });
    await vi.runAllTimersAsync();

    expect(waits()).toEqual([1000, 2000]);
    expect(requests).toHaveBeenCalledTimes(3);
    await rejection;
  });

  it('search treats a delay that is not a number as 1000 ms', async () => {
    const requests = fakeSearchApi('abc,,+500,-500,1500', [
      ...times(empty, 5),
      match,
    ]);

    const result = client.messages.search(serverId, criteria, {
      timeout: 60000,
    });
    await vi.runAllTimersAsync();

    expect(waits()).toEqual([1000, 1000, 1000, 1000, 1500]);
    expect(requests).toHaveBeenCalledTimes(6);
    expect((await result).items?.map(item => item.id)).toEqual(['match-id']);
  });

  it('search still waits when the wait ends exactly at the timeout', async () => {
    const requests = fakeSearchApi('1000,2000,3000', [empty]);

    const result = client.messages.search(serverId, criteria, {
      timeout: 6000,
      errorOnTimeout: false,
    });
    await vi.runAllTimersAsync();

    expect(waits()).toEqual([1000, 2000, 3000]);
    expect(requests).toHaveBeenCalledTimes(4);
    expect((await result).items).toEqual([]);
  });

  it('search measures elapsed time in milliseconds', async () => {
    const requests = fakeSearchApi('700,1500', [empty]);

    const result = client.messages.search(serverId, criteria, {
      timeout: 2000,
      errorOnTimeout: false,
    });
    await vi.runAllTimersAsync();

    expect(waits()).toEqual([700]);
    expect(requests).toHaveBeenCalledTimes(2);
    expect((await result).items).toEqual([]);
  });

  it('search reads the delay from the latest response', async () => {
    const requests = fakeSearchApi(undefined, [
      withDelay(empty, '500'),
      withDelay(empty, '1500'),
      match,
    ]);

    const result = client.messages.search(serverId, criteria, {
      timeout: 60000,
    });
    await vi.runAllTimersAsync();

    expect(waits()).toEqual([500, 1500]);
    expect(requests).toHaveBeenCalledTimes(3);
    expect((await result).items?.map(item => item.id)).toEqual(['match-id']);
  });

  it('preview waits 1000 ms when there is no delay header', async () => {
    const requests = fakePreviewApi(undefined, [pending, ready]);

    const result = client.files.getPreview('preview-id');
    await vi.runAllTimersAsync();

    expect(waits()).toEqual([1000]);
    expect(requests).toHaveBeenCalledTimes(2);
    expect(await result).toEqual(imageBytes);
  });

  it('preview waits a sub-second delay as given', async () => {
    const requests = fakePreviewApi('500', [pending, ready]);

    const result = client.files.getPreview('preview-id');
    await vi.runAllTimersAsync();

    expect(waits()).toEqual([500]);
    expect(requests).toHaveBeenCalledTimes(2);
    expect(await result).toEqual(imageBytes);
  });

  it('preview waits a delay over one second as given', async () => {
    const requests = fakePreviewApi('1500', [pending, ready]);

    const result = client.files.getPreview('preview-id');
    await vi.runAllTimersAsync();

    expect(waits()).toEqual([1500]);
    expect(requests).toHaveBeenCalledTimes(2);
    expect(await result).toEqual(imageBytes);
  });

  it('preview uses each listed delay in turn, then repeats the last', async () => {
    const requests = fakePreviewApi('1000,2000,3000', [
      ...times(pending, 4),
      ready,
    ]);

    const result = client.files.getPreview('preview-id');
    await vi.runAllTimersAsync();

    expect(waits()).toEqual([1000, 2000, 3000, 3000]);
    expect(requests).toHaveBeenCalledTimes(5);
    expect(await result).toEqual(imageBytes);
  });

  it('preview treats a delay that is not a number as 1000 ms', async () => {
    const requests = fakePreviewApi('abc,,+500,-500,1500', [
      ...times(pending, 5),
      ready,
    ]);

    const result = client.files.getPreview('preview-id');
    await vi.runAllTimersAsync();

    expect(waits()).toEqual([1000, 1000, 1000, 1000, 1500]);
    expect(requests).toHaveBeenCalledTimes(6);
    expect(await result).toEqual(imageBytes);
  });

  it('preview throws a timeout error when the preview is not ready in time', async () => {
    const requests = fakePreviewApi('60000', [pending]);

    const result = client.files.getPreview('preview-id');
    const rejection = expect(result).rejects.toMatchObject({
      errorType: 'preview_timeout',
    });
    await vi.runAllTimersAsync();

    expect(waits()).toEqual([60000, 60000]);
    expect(requests).toHaveBeenCalledTimes(3);
    await rejection;
  });

  it('preview measures elapsed time in milliseconds', async () => {
    const requests = fakePreviewApi('60700,59500', [pending]);

    const result = client.files.getPreview('preview-id');
    const rejection = expect(result).rejects.toMatchObject({
      errorType: 'preview_timeout',
    });
    await vi.runAllTimersAsync();

    expect(waits()).toEqual([60700]);
    expect(requests).toHaveBeenCalledTimes(2);
    await rejection;
  });

  it('preview reads the delay from the latest response', async () => {
    const requests = fakePreviewApi(undefined, [
      withDelay(pending, '500'),
      withDelay(pending, '1500'),
      ready,
    ]);

    const result = client.files.getPreview('preview-id');
    await vi.runAllTimersAsync();

    expect(waits()).toEqual([500, 1500]);
    expect(requests).toHaveBeenCalledTimes(3);
    expect(await result).toEqual(imageBytes);
  });
});
