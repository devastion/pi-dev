import {
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
} from '@earendil-works/pi-ai';
import type {
  FauxResponseStep,
  Provider,
  SimpleStreamOptions,
  TranscriptContext,
} from '@earendil-works/pi-ai';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { removeAddedVariables } from './given-variables.ts';
import { parseTraceSetup, TRACE_VARIABLE } from './trace-protocol.ts';
import { writeRecord } from './tracer.ts';

const EXTRA_REQUESTS = 25;

export default function traceModel(pi: ExtensionAPI): void {
  removeAddedVariables();
  const { log, calls } = parseTraceSetup(process.env[TRACE_VARIABLE] ?? '');
  const faux = fauxProvider();
  let requests = 0;
  const stop = (reason: string): never => {
    writeRecord(log, { type: 'stopped', reason });
    process.exit(1);
  };
  const answer: FauxResponseStep = () => {
    faux.appendResponses([answer]);
    const call = calls[requests];
    requests += 1;
    if (requests > calls.length + EXTRA_REQUESTS) {
      stop(
        `the extensions keep asking the model for more, ${String(requests)} requests so far, so the trace was stopped. Look for a handler that sends a message after every turn`,
      );
    }
    return call
      ? fauxAssistantMessage([fauxToolCall(call.tool, call.arguments)], {
          stopReason: 'toolUse',
        })
      : fauxAssistantMessage([fauxText('done')]);
  };
  faux.setResponses([answer]);
  pi.registerProvider(withPayload(faux.provider));
  pi.on('before_provider_headers', (_event, { model }) => {
    if (model?.api !== faux.api) {
      stop(
        `a request was about to go to ${model?.provider ?? 'an unknown model'}/${model?.id ?? ''} instead of pi-dev's fake model, so the trace was stopped before it was sent. Do not select a model in an extension that you trace`,
      );
    }
  });
}

function withPayload(provider: Provider): Provider {
  return {
    ...provider,
    streamSimple: (model, context, options) =>
      provider.streamSimple(model, context, {
        ...options,
        ...reportingPayload(context, options),
      }),
  };
}

function reportingPayload(
  { messages }: TranscriptContext,
  options: SimpleStreamOptions | undefined,
): Pick<SimpleStreamOptions, 'onResponse'> {
  return {
    onResponse: async (response, model) => {
      await options?.onPayload?.({ model: model.id, messages }, model);
      await options?.onResponse?.(response, model);
    },
  };
}
