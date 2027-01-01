import { writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { IncomingMessage } from 'node:http';
import { join } from 'node:path';
import { Type } from 'typebox';
import { Value } from 'typebox/value';

const Completion = Type.Object({
  messages: Type.Array(
    Type.Object({
      role: Type.String(),
      content: Type.Optional(Type.Unknown()),
    }),
  ),
});

export interface ModelRequest {
  system: string;
  toolResults: number;
  body: string;
}

export type ModelReply =
  | { status: number; message: string }
  | { calls: Array<[name: string, args: object]> }
  | { text: string };

export interface ModelServer {
  requests: Array<ModelRequest>;
  register: (agentDir: string) => void;
  close: () => void;
}

export async function startModelServer(
  reply: (request: ModelRequest) => ModelReply,
): Promise<ModelServer> {
  const requests: Array<ModelRequest> = [];
  const server = createServer((incoming, response) => {
    void read(incoming).then((body) => {
      const { messages } = Value.Parse(Completion, JSON.parse(body));
      const request = {
        system: messages
          .filter(({ role }) => role === 'system' || role === 'developer')
          .map(({ content }) => JSON.stringify(content))
          .join('\n'),
        toolResults: messages.filter(({ role }) => role === 'tool').length,
        body,
      };
      requests.push(request);
      const answer = reply(request);
      if ('status' in answer) {
        response.writeHead(answer.status, {
          'content-type': 'application/json',
          'retry-after': '0',
        });
        response.end(JSON.stringify({ error: { message: answer.message } }));
        return;
      }
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end(
        chunks(answer, requests.length)
          .map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`)
          .join('') + 'data: [DONE]\n\n',
      );
    });
  });
  await new Promise<void>((done) => {
    server.listen(0, '127.0.0.1', done);
  });
  const address = server.address();
  const port = typeof address === 'object' ? address?.port : undefined;
  return {
    requests,
    register: (agentDir) => {
      writeFileSync(
        join(agentDir, 'models.json'),
        JSON.stringify({
          providers: {
            local: {
              baseUrl: `http://127.0.0.1:${String(port)}/v1`,
              api: 'openai-completions',
              apiKey: 'test',
              models: [{ id: 'm' }],
            },
          },
        }),
      );
    },
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

function chunks(
  answer: Exclude<ModelReply, { status: number }>,
  sequence: number,
): Array<object> {
  const delta =
    'calls' in answer
      ? {
          tool_calls: answer.calls.map(([name, args], index) => ({
            index,
            id: `call_${String(sequence)}_${String(index)}`,
            type: 'function',
            function: { name, arguments: JSON.stringify(args) },
          })),
        }
      : { content: answer.text };
  const chunk = { id: 'x', object: 'chat.completion.chunk', model: 'm' };
  return [
    {
      ...chunk,
      choices: [{ index: 0, delta: { role: 'assistant', ...delta } }],
    },
    {
      ...chunk,
      choices: [
        {
          index: 0,
          delta: {},
          finish_reason: 'calls' in answer ? 'tool_calls' : 'stop',
        },
      ],
    },
    {
      ...chunk,
      choices: [],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    },
  ];
}

async function read(incoming: IncomingMessage): Promise<string> {
  let body = '';
  for await (const chunk of incoming.setEncoding('utf8')) {
    body += String(chunk);
  }
  return body;
}
