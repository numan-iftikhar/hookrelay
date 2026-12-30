import { App, BootstraplessSynthesizer } from 'aws-cdk-lib';
import { ProductionStack } from './production-stack.js';

const app = new App();
const review = String(app.node.tryGetContext('review')) === 'true';
const domain = app.node.tryGetContext('domain') ?? (review ? 'example.com' : undefined);
const hostedZoneId = app.node.tryGetContext('hostedZoneId') ?? (review ? 'Z000000000000EXAMPLE' : undefined);
const githubRepository = app.node.tryGetContext('githubRepository') ?? 'numan-iftikhar/hookrelay';
const githubOidcProviderArn = app.node.tryGetContext('githubOidcProviderArn');
const account = process.env.CDK_DEFAULT_ACCOUNT;

if (!domain || !/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/i.test(domain)
    || !hostedZoneId || !/^Z[A-Z0-9]+$/.test(hostedZoneId)) {
  throw new Error('Supply the public hosted zone name (domain) and hostedZoneId, or pass -c review=true.');
}
if (!review && (!account || domain === 'example.com' || hostedZoneId.includes('EXAMPLE'))) {
  throw new Error('Deployment requires AWS credentials and a real public hosted zone.');
}
if (!/^[\w.-]+\/[\w.-]+$/.test(githubRepository)) {
  throw new Error('githubRepository must use owner/repository format.');
}

new ProductionStack(app, 'HookrelayProduction', {
  env: { account, region: 'us-east-1' },
  synthesizer: new BootstraplessSynthesizer(),
  domain, hostedZoneId, githubRepository, githubOidcProviderArn, review,
});
