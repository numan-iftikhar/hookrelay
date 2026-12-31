import {
  ArnFormat, CfnOutput, CfnRule, Duration, Fn, RemovalPolicy, Stack, Tags,
  type StackProps,
  aws_certificatemanager as acm, aws_ec2 as ec2, aws_ecr as ecr,
  aws_ecs as ecs, aws_elasticache as cache, aws_elasticloadbalancingv2 as alb,
  aws_iam as iam, aws_logs as logs, aws_rds as rds, aws_route53 as dns,
  aws_route53_targets as targets, aws_secretsmanager as secrets,
} from 'aws-cdk-lib';
import type { Construct } from 'constructs';

interface ProductionProps extends StackProps {
  domain: string;
  hostedZoneId: string;
  githubRepository: string;
  githubOidcProviderArn?: string;
  review: boolean;
}

const name = 'hookrelay-production';
const port = 3000;
const dbPort = 5432;
const redisPort = 6379;
const taskNames = ['api', 'worker', 'web', 'migrate'] as const;
type TaskName = typeof taskNames[number];
const services = ['api', 'worker', 'web'] as const;

export class ProductionStack extends Stack {
  constructor(scope: Construct, id: string, props: ProductionProps) {
    super(scope, id, props);
    if (props.review) {
      new CfnRule(this, 'ReviewOnly', {
        assertions: [{ assert: Fn.conditionEquals('review', 'production'),
          assertDescription: 'Example values are for review only. Synthesize with the real hosted zone.' }],
      });
    }
    Tags.of(this).add('Project', 'hookrelay');
    Tags.of(this).add('Environment', 'production');

    const vpc = new ec2.Vpc(this, 'Vpc', {
      maxAzs: 2,
      natGateways: 0,
      subnetConfiguration: [
        { name: 'Public', subnetType: ec2.SubnetType.PUBLIC, cidrMask: 24 },
        { name: 'Data', subnetType: ec2.SubnetType.PRIVATE_ISOLATED, cidrMask: 24 },
      ],
      restrictDefaultSecurityGroup: false,
    });
    const publicSubnets = { subnetType: ec2.SubnetType.PUBLIC };
    const isolatedSubnets = { subnetType: ec2.SubnetType.PRIVATE_ISOLATED };
    const group = (id: string, allowAllOutbound: boolean) =>
      new ec2.SecurityGroup(this, id, { vpc, allowAllOutbound, description: `Hookrelay ${id}` });
    const edgeGroup = group('AlbSecurityGroup', false);
    const dbGroup = group('PostgresSecurityGroup', false);
    const redisGroup = group('RedisSecurityGroup', false);
    const taskGroups = {
      api: group('ApiSecurityGroup', false),
      worker: group('WorkerSecurityGroup', false),
      web: group('WebSecurityGroup', false),
      migrate: group('MigrationSecurityGroup', false),
    };
    edgeGroup.addIngressRule(ec2.Peer.anyIpv4(), ec2.Port.tcp(443), 'Public HTTPS');
    for (const task of ['api', 'web'] as const) {
      taskGroups[task].connections.allowFrom(edgeGroup, ec2.Port.tcp(port), 'ALB forwarding');
    }
    for (const task of ['api', 'worker', 'migrate'] as const) {
      taskGroups[task].connections.allowTo(dbGroup, ec2.Port.tcp(dbPort), 'PostgreSQL');
    }
    for (const task of ['api', 'worker'] as const) {
      taskGroups[task].connections.allowTo(redisGroup, ec2.Port.tcp(redisPort), 'Redis TLS');
    }
    for (const task of ['api', 'web', 'migrate'] as const) {
      taskGroups[task].addEgressRule(ec2.Peer.anyIpv4(), ec2.Port.tcp(443), 'AWS APIs, ECR and HTTPS');
    }
    // The worker needs outbound HTTPS to customer endpoints, including custom TLS ports.
    // The application validates each destination at connection time.
    taskGroups.worker.addEgressRule(ec2.Peer.anyIpv4(), ec2.Port.allTcp(), 'AWS APIs and public webhook destinations');

    const database = new rds.DatabaseInstance(this, 'Postgres', {
      vpc, vpcSubnets: isolatedSubnets, securityGroups: [dbGroup], port: dbPort,
      engine: rds.DatabaseInstanceEngine.postgres({ version: rds.PostgresEngineVersion.of('17', '17') }),
      instanceType: new ec2.InstanceType('t4g.micro'),
      credentials: rds.Credentials.fromGeneratedSecret('hookrelay'),
      databaseName: 'hookrelay',
      parameters: { 'rds.force_ssl': '1' },
      storageType: rds.StorageType.GP3, allocatedStorage: 20, storageEncrypted: true,
      multiAz: false, publiclyAccessible: false, backupRetention: Duration.days(1),
      deleteAutomatedBackups: true, deletionProtection: false, removalPolicy: RemovalPolicy.DESTROY,
    });
    const databaseSecret = database.secret!;
    databaseSecret.applyRemovalPolicy(RemovalPolicy.DESTROY);
    const encryptionKey = new secrets.Secret(this, 'EndpointEncryptionKey', {
      description: 'Hookrelay endpoint encryption key, 32 bytes in unpadded base64',
      generateSecretString: {
        passwordLength: 43, requireEachIncludedType: false,
        excludeCharacters: Array.from({ length: 94 }, (_, i) => String.fromCharCode(33 + i))
          .filter(character => !/[A-Za-z0-9+/]/.test(character)).join(''),
      },
      removalPolicy: RemovalPolicy.DESTROY,
    });

    const redisSubnets = new cache.CfnSubnetGroup(this, 'RedisSubnets', {
      description: 'Hookrelay isolated Redis subnets',
      subnetIds: vpc.selectSubnets(isolatedSubnets).subnetIds,
    });
    const redisParameters = new cache.CfnParameterGroup(this, 'RedisParameters', {
      cacheParameterGroupFamily: 'redis7', description: 'Preserve queued jobs when Redis is full',
      properties: { 'maxmemory-policy': 'noeviction' },
    });
    const redis = new cache.CfnReplicationGroup(this, 'Redis', {
      replicationGroupDescription: 'Hookrelay single node Redis',
      engine: 'redis', engineVersion: '7.1', cacheNodeType: 'cache.t4g.micro',
      numCacheClusters: 1, automaticFailoverEnabled: false, multiAzEnabled: false,
      port: redisPort, cacheSubnetGroupName: redisSubnets.ref, cacheParameterGroupName: redisParameters.ref,
      securityGroupIds: [redisGroup.securityGroupId], atRestEncryptionEnabled: true,
      transitEncryptionEnabled: true, transitEncryptionMode: 'required', snapshotRetentionLimit: 0,
    });
    redis.applyRemovalPolicy(RemovalPolicy.DESTROY);

    const zone = dns.HostedZone.fromHostedZoneAttributes(this, 'Zone', {
      zoneName: props.domain, hostedZoneId: props.hostedZoneId,
    });
    const webHost = `hookrelay.${props.domain}`;
    const apiHost = `api.hookrelay.${props.domain}`;
    const certificate = new acm.Certificate(this, 'Certificate', {
      domainName: webHost, subjectAlternativeNames: [apiHost],
      validation: acm.CertificateValidation.fromDns(zone),
    });
    const loadBalancer = new alb.ApplicationLoadBalancer(this, 'Alb', {
      vpc, internetFacing: true, securityGroup: edgeGroup, vpcSubnets: publicSubnets,
    });
    const listener = loadBalancer.addListener('Https', {
      port: 443, protocol: alb.ApplicationProtocol.HTTPS, open: false,
      certificates: [certificate], sslPolicy: alb.SslPolicy.RECOMMENDED_TLS,
      defaultAction: alb.ListenerAction.fixedResponse(404),
    });
    for (const [id, recordName] of [['WebDns', webHost], ['ApiDns', apiHost]]) {
      new dns.ARecord(this, id, { zone, recordName, target: dns.RecordTarget.fromAlias(new targets.LoadBalancerTarget(loadBalancer)) });
    }
    listener.addAction('BlockMetrics', {
      priority: 5,
      conditions: [alb.ListenerCondition.pathPatterns(['/metrics', '/metrics/*'])],
      action: alb.ListenerAction.fixedResponse(404),
    });

    const cluster = new ecs.Cluster(this, 'Cluster', { vpc, clusterName: name });
    const repository = (id: string, suffix: string) => new ecr.Repository(this, id, {
      repositoryName: `${name}-${suffix}`, imageTagMutability: ecr.TagMutability.IMMUTABLE,
      imageScanOnPush: true, emptyOnDelete: true, removalPolicy: RemovalPolicy.DESTROY,
      lifecycleRules: [{ description: 'Clear untagged build artifacts', tagStatus: ecr.TagStatus.UNTAGGED, maxImageAge: Duration.days(7) }],
    });
    const apiRepository = repository('ApiImages', 'api');
    const webRepository = repository('WebImages', 'web');
    const definitions: Record<string, ecs.FargateTaskDefinition> = {};
    for (const task of taskNames) {
      const taskId = task[0].toUpperCase() + task.slice(1);
      const hasDatabase = task !== 'web';
      const hasRedis = task === 'api' || task === 'worker';
      const executionRole = new iam.Role(this, `${taskId}ExecutionRole`, {
        assumedBy: new iam.ServicePrincipal('ecs-tasks.amazonaws.com'),
      });
      const taskRole = new iam.Role(this, `${taskId}Role`, {
        assumedBy: new iam.ServicePrincipal('ecs-tasks.amazonaws.com'),
      });
      const definition = new ecs.FargateTaskDefinition(this, `${taskId}Task`, {
        family: `${name}-${task}`, cpu: 256, memoryLimitMiB: 512, taskRole, executionRole,
        runtimePlatform: { cpuArchitecture: ecs.CpuArchitecture.ARM64, operatingSystemFamily: ecs.OperatingSystemFamily.LINUX },
      });
      definitions[task] = definition;
      const logGroup = new logs.LogGroup(this, `${taskId}Logs`, {
        logGroupName: `/ecs/${name}/${task}`, retention: logs.RetentionDays.ONE_WEEK, removalPolicy: RemovalPolicy.DESTROY,
      });
      const environment: Record<string, string> = { NODE_ENV: 'production' };
      const taskSecrets: Record<string, ecs.Secret> = {};
      if (hasDatabase) {
        Object.assign(environment, {
          DB_HOST: database.dbInstanceEndpointAddress, DB_PORT: database.dbInstanceEndpointPort,
          DB_NAME: 'hookrelay', DB_TLS: 'true',
        });
        taskSecrets.DB_USER = ecs.Secret.fromSecretsManager(databaseSecret, 'username');
        taskSecrets.DB_PASSWORD = ecs.Secret.fromSecretsManager(databaseSecret, 'password');
      }
      if (hasRedis) {
        Object.assign(environment, {
          REDIS_HOST: redis.attrPrimaryEndPointAddress, REDIS_PORT: redis.attrPrimaryEndPointPort, REDIS_TLS: 'true',
          RUN_WORKER: String(task === 'worker'), RUN_SWEEPER: String(task === 'worker'),
        });
        taskSecrets.SECRET_ENCRYPTION_KEY = ecs.Secret.fromSecretsManager(encryptionKey);
      }
      if (task === 'web') environment.API_URL = `https://${apiHost}`;

      const container = definition.addContainer('app', {
        image: ecs.ContainerImage.fromEcrRepository(task === 'web' ? webRepository : apiRepository, 'unreleased'),
        environment, secrets: taskSecrets, user: '1000',
        logging: ecs.LogDrivers.awsLogs({ logGroup, streamPrefix: task }),
        command: task === 'worker' ? ['node', 'apps/api/dist/worker-main.js']
          : task === 'migrate' ? ['node', 'apps/api/dist/db/migrate.js'] : undefined,
      });
      if (task === 'api' || task === 'web') container.addPortMappings({ containerPort: port });
      if (task === 'migrate') continue;
      const service = new ecs.FargateService(this, `${taskId}Service`, {
        cluster, taskDefinition: definition, securityGroups: [taskGroups[task]], vpcSubnets: publicSubnets,
        serviceName: `${name}-${task}`, assignPublicIp: true, desiredCount: 0,
        minHealthyPercent: 100, maxHealthyPercent: 200,
        circuitBreaker: { rollback: true },
        healthCheckGracePeriod: task === 'worker' ? undefined : Duration.seconds(90),
      });
      if (task === 'worker') continue;
      listener.addTargets(`${taskId}Targets`, {
        port, protocol: alb.ApplicationProtocol.HTTP,
        targets: [service.loadBalancerTarget({ containerName: 'app', containerPort: port })],
        conditions: [alb.ListenerCondition.hostHeaders([task === 'api' ? apiHost : webHost])],
        priority: task === 'api' ? 10 : 20,
        healthCheck: { path: task === 'api' ? '/health/ready' : '/login', healthyHttpCodes: '200' },
        deregistrationDelay: Duration.seconds(30),
      });
    }

    const provider = props.githubOidcProviderArn
      ? iam.OpenIdConnectProvider.fromOpenIdConnectProviderArn(this, 'GitHubOidc', props.githubOidcProviderArn)
      : new iam.OidcProviderNative(this, 'GitHubOidc', {
        url: 'https://token.actions.githubusercontent.com', clientIds: ['sts.amazonaws.com'],
      });
    const releaseRole = new iam.Role(this, 'ReleaseRole', {
      roleName: `${name}-release`,
      assumedBy: new iam.FederatedPrincipal(provider.openIdConnectProviderArn, {
        StringEquals: {
          'token.actions.githubusercontent.com:aud': 'sts.amazonaws.com',
          'token.actions.githubusercontent.com:sub': `repo:${props.githubRepository}:environment:production`,
        },
      }, 'sts:AssumeRoleWithWebIdentity'),
    });
    apiRepository.grantPullPush(releaseRole);
    webRepository.grantPullPush(releaseRole);
    const ecsArn = (resource: string, resourceName: string) =>
      this.formatArn({ service: 'ecs', resource, resourceName, arnFormat: ArnFormat.SLASH_RESOURCE_NAME });
    releaseRole.addToPrincipalPolicy(new iam.PolicyStatement({
      actions: ['ecs:DescribeTaskDefinition', 'ecs:RegisterTaskDefinition'], resources: ['*'],
    }));
    releaseRole.addToPrincipalPolicy(new iam.PolicyStatement({
      actions: ['ecs:DescribeServices', 'ecs:UpdateService'],
      resources: services.map(task => ecsArn('service', `${name}/${name}-${task}`)),
    }));
    releaseRole.addToPrincipalPolicy(new iam.PolicyStatement({
      actions: ['ecs:RunTask'], resources: [ecsArn('task-definition', `${name}-migrate:*`)],
      conditions: { ArnEquals: { 'ecs:cluster': cluster.clusterArn } },
    }));
    releaseRole.addToPrincipalPolicy(new iam.PolicyStatement({
      actions: ['ecs:DescribeTasks'], resources: [ecsArn('task', `${name}/*`)],
    }));
    releaseRole.addToPrincipalPolicy(new iam.PolicyStatement({
      actions: ['iam:PassRole'],
      resources: taskNames.flatMap(task => [definitions[task].taskRole.roleArn, definitions[task].executionRole!.roleArn]),
      conditions: { StringEquals: { 'iam:PassedToService': 'ecs-tasks.amazonaws.com' } },
    }));
    releaseRole.addToPrincipalPolicy(new iam.PolicyStatement({
      actions: ['cloudformation:DescribeStacks'],
      resources: [this.formatArn({ service: 'cloudformation', resource: 'stack',
        resourceName: `${this.stackName}/*`, arnFormat: ArnFormat.SLASH_RESOURCE_NAME })],
    }));

    new CfnOutput(this, 'ReleaseRoleArn', { value: releaseRole.roleArn });
    new CfnOutput(this, 'ClusterName', { value: cluster.clusterName });
    new CfnOutput(this, 'ApiRepositoryUri', { value: apiRepository.repositoryUri });
    new CfnOutput(this, 'WebRepositoryUri', { value: webRepository.repositoryUri });
    new CfnOutput(this, 'MigrationSecurityGroupId', { value: taskGroups.migrate.securityGroupId });
    new CfnOutput(this, 'PublicSubnets', { value: Fn.join(',', vpc.selectSubnets(publicSubnets).subnetIds) });
    for (const task of taskNames) {
      new CfnOutput(this, `BaseTask${task[0].toUpperCase()}${task.slice(1)}`, { value: definitions[task].taskDefinitionArn });
    }
    new CfnOutput(this, 'ApiUrl', { value: `https://${apiHost}` });
    new CfnOutput(this, 'WebUrl', { value: `https://${webHost}` });
  }
}
