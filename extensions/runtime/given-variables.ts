const NAMES_VARIABLE = 'PI_DEV_GIVEN_VARIABLES';
const SET_BY_PI_OR_TMUX = /^(?:PI_|TMUX|TERM|COLORTERM$)/;

export const withGivenNames = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => ({
  ...env,
  [NAMES_VARIABLE]: Object.keys(env).join(','),
});

export function removeAddedVariables(): void {
  const given = new Set(process.env[NAMES_VARIABLE]?.split(','));
  for (const name of Object.keys(process.env)) {
    if (!given.has(name) && !SET_BY_PI_OR_TMUX.test(name)) {
      delete process.env[name];
    }
  }
}
