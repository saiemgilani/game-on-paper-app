// The paid model test of the season finders' question reader (eval/seasonRead.eval.ts): the unit tests' setup without their network
// guard. Never part of `npm test`: it spends money.
import type { ConfigEnv, UserConfig } from 'vite';
import base from './vitest.config';

export default async (env: ConfigEnv) => {
    const config = await (base as unknown as (env: ConfigEnv) => Promise<UserConfig & { test?: object }>)(env);
    return { ...config, test: { ...config.test, include: ['eval/**/*.eval.ts'], setupFiles: [], testTimeout: 3_600_000 } };
};
