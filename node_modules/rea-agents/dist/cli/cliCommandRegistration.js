export const plain = (load, register) => ({ analysis: false, load, register });
export const cliRegistrar = (load, name) => plain(load, (module, context) => module[name](context.cli, context.logger));
export const cliRegistrarWithEnvironment = (load, name) => plain(load, (module, context) => module[name](context.cli, context.logger, context.environment));
export const withAnalysis = (load, register) => ({ analysis: true, load, register });
