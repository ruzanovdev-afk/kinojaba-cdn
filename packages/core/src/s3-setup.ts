/**
 * Идемпотентная настройка бакетов: создание, публичное чтение медиа, CORS, lifecycle.
 * Провайдеры поддерживают не всё (MinIO — без bucket CORS, R2 — без bucket policy),
 * поэтому неподдержанные шаги только предупреждают.
 */
import {
  CreateBucketCommand,
  HeadBucketCommand,
  PutBucketCorsCommand,
  PutBucketLifecycleConfigurationCommand,
  PutBucketPolicyCommand,
  type LifecycleRule,
  type TransitionStorageClass,
} from '@aws-sdk/client-s3';
import { env } from './env.ts';
import { buckets, s3 } from './s3.ts';

async function step(name: string, fn: () => Promise<unknown>): Promise<void> {
  try {
    await fn();
    console.log(`✓ ${name}`);
  } catch (err) {
    const e = err as { name?: string; message?: string };
    console.warn(`! ${name}: ${e.name ?? ''} ${e.message ?? err}`);
  }
}

async function ensureBucket(bucket: string): Promise<void> {
  try {
    await s3().send(new HeadBucketCommand({ Bucket: bucket }));
    console.log(`✓ бакет ${bucket} уже есть`);
  } catch {
    await s3().send(new CreateBucketCommand({ Bucket: bucket }));
    console.log(`✓ бакет ${bucket} создан`);
  }
}

export async function setupBuckets(): Promise<void> {
  const { media, originals } = buckets();
  await ensureBucket(media);
  await ensureBucket(originals);

  await step(`публичное чтение ${media}`, () =>
    s3().send(
      new PutBucketPolicyCommand({
        Bucket: media,
        Policy: JSON.stringify({
          Version: '2012-10-17',
          Statement: [
            {
              Effect: 'Allow',
              Principal: { AWS: ['*'] },
              Action: ['s3:GetObject'],
              Resource: [`arn:aws:s3:::${media}/*`],
            },
          ],
        }),
      }),
    ),
  );

  await step(`CORS ${media} (плеер)`, () =>
    s3().send(
      new PutBucketCorsCommand({
        Bucket: media,
        CORSConfiguration: {
          CORSRules: [
            {
              AllowedOrigins: ['*'],
              AllowedMethods: ['GET', 'HEAD'],
              AllowedHeaders: ['Range'],
              ExposeHeaders: ['Content-Length', 'Content-Range', 'ETag'],
              MaxAgeSeconds: 86400,
            },
          ],
        },
      }),
    ),
  );

  await step(`CORS ${originals} (загрузка из админки)`, () =>
    s3().send(
      new PutBucketCorsCommand({
        Bucket: originals,
        CORSConfiguration: {
          CORSRules: [
            {
              AllowedOrigins: ['*'],
              AllowedMethods: ['PUT'],
              AllowedHeaders: ['*'],
              ExposeHeaders: ['ETag'],
              MaxAgeSeconds: 3600,
            },
          ],
        },
      }),
    ),
  );

  const e = env();
  const rules: LifecycleRule[] = [
    {
      ID: 'abort-incomplete-multipart',
      Status: 'Enabled',
      Filter: { Prefix: '' },
      AbortIncompleteMultipartUpload: { DaysAfterInitiation: 1 },
    },
  ];
  if (e.ORIGINALS_TRANSITION_CLASS) {
    rules.push({
      ID: 'originals-to-cold',
      Status: 'Enabled',
      Filter: { Prefix: 'originals/' },
      Transitions: [
        {
          Days: e.ORIGINALS_TRANSITION_DAYS,
          StorageClass: e.ORIGINALS_TRANSITION_CLASS as TransitionStorageClass,
        },
      ],
    });
  }
  await step(`lifecycle ${originals}`, () =>
    s3().send(
      new PutBucketLifecycleConfigurationCommand({ Bucket: originals, LifecycleConfiguration: { Rules: rules } }),
    ),
  );
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await setupBuckets();
}
