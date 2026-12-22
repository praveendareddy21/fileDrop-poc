import { GridFSBucket, MongoClient, type Collection, type Db, type ObjectId } from 'mongodb';
import type { DocumentStatus } from '@filedrop/shared';

/** The `documents` collection record (the only metadata the app keeps). */
export interface DocumentRecord {
  _id: ObjectId;
  name: string;
  mimeType: string;
  size: number;
  sha256: string;
  fileId: ObjectId;
  status: DocumentStatus;
  description: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface Store {
  client: MongoClient;
  db: Db;
  documents: Collection<DocumentRecord>;
  bucket: GridFSBucket;
}

export async function connectStore(url: string): Promise<Store> {
  const client = new MongoClient(url, { serverSelectionTimeoutMS: 30_000 });
  await client.connect();
  const db = client.db();
  const documents = db.collection<DocumentRecord>('documents');
  const bucket = new GridFSBucket(db, { bucketName: 'originals' });

  await documents.createIndexes([
    { key: { createdAt: -1 } },
    { key: { size: 1 } },
    { key: { status: 1 } },
    // Duplicate uploads are rejected on this index (race-safe).
    { key: { sha256: 1 }, unique: true },
    { key: { name: 'text', description: 'text' }, name: 'text_name_description' },
  ]);
  return { client, db, documents, bucket };
}
