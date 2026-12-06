import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { NextRequest } from 'next/server';
import { renderToBuffer } from '@react-pdf/renderer';

// ─── Isolated Test Environment Configuration (Zero Production DB Contact) ────
(process.env as Record<string, string>).NODE_ENV = 'test';
process.env.SESSION_SECRET = crypto.randomBytes(32).toString('hex');
process.env.INVOICE_TOKEN_SECRET = crypto.randomBytes(32).toString('hex');
process.env.MONGODB_URI = 'mongodb://127.0.0.1:27017/mc_isolated_variant_tests';

import mongoose from 'mongoose';

const globalCache = globalThis as unknown as {
  mongooseCache?: {
    conn: typeof mongoose;
    promise: Promise<typeof mongoose>;
  };
};
globalCache.mongooseCache = {
  conn: mongoose,
  promise: Promise.resolve(mongoose),
};

// ─── Minimal In-Memory MongoDB Query Engine & Model Adapter ──────────────────
type JsonRecord = Record<string, unknown>;

interface VariantTestRow extends JsonRecord {
  id: string;
  name?: string;
  sku?: string;
  price?: number;
  priceType?: string;
  priceOnRequest?: boolean;
  stock?: number;
  inStock?: boolean;
  isActive?: boolean;
}

interface TestProductRow extends JsonRecord {
  id: string;
  name: string;
  category: string;
  categoryLabel: string;
  price: number;
  images: string[];
  shortDesc: string;
  description: string;
  stockCount: number;
  inStock: boolean;
  variants: VariantTestRow[];
}

interface TestOrderRow extends JsonRecord {
  id: string;
  totalAmount: number;
  hasUnresolvedPorItems?: boolean;
  items: Array<{
    id?: string;
    parentProductId?: string;
    variantId?: string;
    variantName?: string;
    sku?: string;
    image?: string;
    price?: number;
  }>;
}

function getByPath(obj: unknown, dotPath: string): unknown {
  const parts = dotPath.split('.');
  let cur: unknown[] = [obj];
  for (const part of parts) {
    const next: unknown[] = [];
    for (const item of cur) {
      if (item === null || item === undefined) continue;
      if (Array.isArray(item)) {
        for (const el of item) {
          if (el && typeof el === 'object' && part in (el as JsonRecord)) {
            next.push((el as JsonRecord)[part]);
          }
        }
      } else if (typeof item === 'object' && part in (item as JsonRecord)) {
        next.push((item as JsonRecord)[part]);
      }
    }
    cur = next;
  }
  return parts.length === 1 && !Array.isArray(obj) && obj && typeof obj === 'object'
    ? (obj as JsonRecord)[dotPath]
    : cur.length === 1
      ? cur[0]
      : cur;
}

function matchCondition(val: unknown, cond: unknown): boolean {
  if (cond instanceof RegExp) {
    if (Array.isArray(val)) return val.some((v) => cond.test(String(v ?? '')));
    return cond.test(String(val ?? ''));
  }
  if (cond !== null && typeof cond === 'object' && !Array.isArray(cond)) {
    const condObj = cond as JsonRecord;
    const ops = Object.keys(condObj);
    if (ops.some((k) => k.startsWith('$'))) {
      for (const op of ops) {
        const arg = condObj[op];
        if (op === '$ne') {
          if (Array.isArray(val) ? val.includes(arg) : val === arg) return false;
        } else if (op === '$in') {
          const list = Array.isArray(arg) ? arg : [];
          const matched = Array.isArray(val)
            ? val.some((item) => list.some((a) => (a instanceof RegExp ? a.test(String(item)) : a === item)))
            : list.some((a) => (a instanceof RegExp ? a.test(String(val)) : a === val));
          if (!matched) return false;
        } else if (op === '$nin') {
          const list = Array.isArray(arg) ? arg : [];
          const matched = Array.isArray(val)
            ? val.some((item) => list.some((a) => (a instanceof RegExp ? a.test(String(item)) : a === item)))
            : list.some((a) => (a instanceof RegExp ? a.test(String(val)) : a === val));
          if (matched) return false;
        } else if (op === '$not') {
          if (arg && typeof arg === 'object' && '$elemMatch' in (arg as JsonRecord)) {
            const elemFilter = (arg as { $elemMatch: JsonRecord }).$elemMatch;
            if (Array.isArray(val) && val.some((el) => matchesQuery(el, elemFilter).matched)) return false;
          } else if (matchCondition(val, arg)) {
            return false;
          }
        } else if (op === '$gt') {
          if (!(typeof val === 'number' && typeof arg === 'number' && val > arg)) return false;
        } else if (op === '$gte') {
          if (!(typeof val === 'number' && typeof arg === 'number' && val >= arg)) return false;
        } else if (op === '$lt') {
          if (!(typeof val === 'number' && typeof arg === 'number' && val < arg)) return false;
        } else if (op === '$lte') {
          if (!(typeof val === 'number' && typeof arg === 'number' && val <= arg)) return false;
        } else if (op === '$size') {
          if (!Array.isArray(val) || val.length !== arg) return false;
        } else if (op === '$elemMatch') {
          const elemFilter = (arg ?? {}) as JsonRecord;
          if (!Array.isArray(val) || !val.some((el) => matchesQuery(el, elemFilter).matched)) return false;
        }
      }
      return true;
    }
  }
  if (Array.isArray(val)) {
    return val.some((el) => el === cond);
  }
  return val === cond;
}

function matchesQuery(doc: unknown, query: JsonRecord = {}): { matched: boolean; positionalIdx: number } {
  let positionalIdx = -1;
  const docObj = (doc ?? {}) as JsonRecord;
  for (const [key, cond] of Object.entries(query)) {
    if (key === '$and') {
      for (const sub of (cond as JsonRecord[])) {
        const res = matchesQuery(docObj, sub);
        if (!res.matched) return { matched: false, positionalIdx: -1 };
        if (res.positionalIdx !== -1) positionalIdx = res.positionalIdx;
      }
    } else if (key === '$or') {
      let ok = false;
      for (const sub of (cond as JsonRecord[])) {
        const res = matchesQuery(docObj, sub);
        if (res.matched) {
          ok = true;
          if (res.positionalIdx !== -1) positionalIdx = res.positionalIdx;
          break;
        }
      }
      if (!ok) return { matched: false, positionalIdx: -1 };
    } else if (cond && typeof cond === 'object' && '$elemMatch' in (cond as JsonRecord)) {
      const arr = docObj[key];
      if (!Array.isArray(arr)) return { matched: false, positionalIdx: -1 };
      const elemFilter = (cond as { $elemMatch: JsonRecord }).$elemMatch;
      const idx = arr.findIndex((el) => matchesQuery(el, elemFilter).matched);
      if (idx === -1) return { matched: false, positionalIdx: -1 };
      positionalIdx = idx;
    } else {
      const val = getByPath(docObj, key);
      if (!matchCondition(val, cond)) return { matched: false, positionalIdx: -1 };
      if (key.startsWith('variants.') && Array.isArray(docObj.variants) && positionalIdx === -1) {
        const subKey = key.slice('variants.'.length);
        const found = (docObj.variants as JsonRecord[]).findIndex((v) => matchCondition(v?.[subKey], cond));
        if (found !== -1) positionalIdx = found;
      }
    }
  }
  return { matched: true, positionalIdx };
}

function clone<T>(v: T): T {
  try {
    return structuredClone(v);
  } catch {
    return JSON.parse(JSON.stringify(v)) as T;
  }
}

function setByDot(obj: JsonRecord, dotPath: string, value: unknown, posIdx: number) {
  if (dotPath.includes('.$') && posIdx < 0) {
    throw new Error(`Unsafe positional $set without matched array element: ${dotPath}`);
  }
  const parts = dotPath.split('.').map((p) => (p === '$' ? String(posIdx) : p));
  let cur: JsonRecord = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    if (cur[parts[i]] === undefined || cur[parts[i]] === null) cur[parts[i]] = {};
    cur = cur[parts[i]] as JsonRecord;
  }
  cur[parts[parts.length - 1]] = clone(value);
}

function incByDot(obj: JsonRecord, dotPath: string, delta: number, posIdx: number) {
  if (dotPath.includes('.$') && posIdx < 0) {
    throw new Error(`Unsafe positional $inc without matched array element: ${dotPath}`);
  }
  const parts = dotPath.split('.').map((p) => (p === '$' ? String(posIdx) : p));
  let cur: JsonRecord = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    if (cur[parts[i]] === undefined || cur[parts[i]] === null) cur[parts[i]] = {};
    cur = cur[parts[i]] as JsonRecord;
  }
  const leaf = parts[parts.length - 1];
  const prev = typeof cur[leaf] === 'number' ? (cur[leaf] as number) : 0;
  cur[leaf] = prev + delta;
}

interface QueryChain<T> extends PromiseLike<T> {
  sort: (s: Record<string, 1 | -1>) => QueryChain<T>;
  select: () => QueryChain<T>;
  skip: (n: number) => QueryChain<T>;
  limit: (n: number) => QueryChain<T>;
  lean: () => QueryChain<T>;
  exec: () => Promise<T>;
  catch: <R = never>(onRejected?: ((reason: unknown) => R | PromiseLike<R>) | null) => Promise<T | R>;
  finally: (cb?: (() => void) | null) => Promise<T>;
}

class InMemoryModelAdapter<TRow extends JsonRecord = JsonRecord> {
  rows: TRow[] = [];
  private uniqueKey?: string;

  constructor(uniqueKey?: string) {
    this.uniqueKey = uniqueKey;
  }

  private wrapDoc(raw: TRow): TRow {
    const doc = clone(raw) as JsonRecord;
    doc._id = doc._id || crypto.randomBytes(12).toString('hex');
    doc.toObject = () => {
      const plain = clone(doc);
      delete plain.toObject;
      delete plain.save;
      delete plain.markModified;
      return plain;
    };
    doc.markModified = () => {};
    doc.save = async () => {
      const idx = this.rows.findIndex((r) => r._id === doc._id || (doc.id && r.id === doc.id));
      const cleanDoc = (doc.toObject as () => TRow)();
      (cleanDoc as JsonRecord).updatedAt = new Date().toISOString();
      if (idx !== -1) this.rows[idx] = cleanDoc;
      else this.rows.push(cleanDoc);
      return doc;
    };
    return doc as TRow;
  }

  private makeQuery<TResult = TRow[]>(listFn: () => TRow[], single: boolean): QueryChain<TResult> {
    let sortSpec: Record<string, 1 | -1> | null = null;
    let skipN = 0;
    let limitN: number | null = null;
    let isLean = false;

    const queryObj: QueryChain<TResult> = {
      sort(s) { sortSpec = s; return queryObj; },
      select() { return queryObj; },
      skip(n) { skipN = n; return queryObj; },
      limit(n) { limitN = n; return queryObj; },
      lean() { isLean = true; return queryObj; },
      exec: async () => {
        let items = listFn();
        if (sortSpec && items.length > 1) {
          const [field, dir] = Object.entries(sortSpec)[0] as [string, number];
          items = [...items].sort((a, b) => {
            const va = String(a?.[field] ?? '');
            const vb = String(b?.[field] ?? '');
            return va < vb ? -dir : va > vb ? dir : 0;
          });
        }
        if (skipN > 0) items = items.slice(skipN);
        if (limitN !== null) items = items.slice(0, limitN);
        if (single) {
          if (!items[0]) return null as unknown as TResult;
          return (isLean ? clone(items[0]) : this.wrapDoc(items[0])) as unknown as TResult;
        }
        return items.map((x) => (isLean ? clone(x) : this.wrapDoc(x))) as unknown as TResult;
      },
      then(onFulfilled, onRejected) {
        return queryObj.exec().then(onFulfilled, onRejected);
      },
      catch(onRejected) {
        return queryObj.exec().catch(onRejected);
      },
      finally(cb) {
        return queryObj.exec().finally(cb);
      },
    };
    return queryObj;
  }

  find(filter: JsonRecord = {}) {
    return this.makeQuery<TRow[]>(() => this.rows.filter((d) => matchesQuery(d, filter).matched), false);
  }

  findOne(filter: JsonRecord = {}) {
    return this.makeQuery<TRow | null>(() => {
      const m = this.rows.find((d) => matchesQuery(d, filter).matched);
      return m ? [m] : [];
    }, true);
  }

  findById(id: string) {
    return this.findOne({ _id: id });
  }

  async countDocuments(filter: JsonRecord = {}) {
    return this.rows.filter((d) => matchesQuery(d, filter).matched).length;
  }

  async aggregate(): Promise<unknown[]> {
    return [];
  }

  async create(input: JsonRecord | JsonRecord[]) {
    const arr = Array.isArray(input) ? input : [input];
    const createdDocs: TRow[] = [];
    for (const item of arr) {
      const doc = clone(item) as TRow & {
        _id?: string;
        createdAt?: string;
        updatedAt?: string;
        idempotencyKey?: string;
      };
      doc._id = doc._id || crypto.randomBytes(12).toString('hex');
      doc.createdAt = doc.createdAt || new Date().toISOString();
      doc.updatedAt = new Date().toISOString();
      if (this.uniqueKey && doc[this.uniqueKey]) {
        const dup = this.rows.find((r) => r[this.uniqueKey!] === doc[this.uniqueKey!]);
        if (dup) {
          const err = new Error(`E11000 duplicate key on ${this.uniqueKey}`) as Error & {
            code?: number;
            keyPattern?: Record<string, number>;
          };
          err.code = 11000;
          err.keyPattern = { [this.uniqueKey]: 1 };
          throw err;
        }
      }
      if (doc.idempotencyKey) {
        const dupIdemp = this.rows.find((r) => r.idempotencyKey === doc.idempotencyKey);
        if (dupIdemp) {
          const err = new Error('E11000 duplicate key on idempotencyKey') as Error & {
            code?: number;
            keyPattern?: Record<string, number>;
          };
          err.code = 11000;
          err.keyPattern = { idempotencyKey: 1 };
          throw err;
        }
      }
      this.rows.push(doc);
      createdDocs.push(this.wrapDoc(doc));
    }
    return Array.isArray(input) ? createdDocs : createdDocs[0];
  }

  findOneAndUpdate(
    filter: JsonRecord,
    update: JsonRecord,
    options: { new?: boolean; upsert?: boolean } = {},
  ) {
    return this.makeQuery<TRow | null>(() => {
      let matchIdx = -1;
      let posIdx = -1;
      for (let i = 0; i < this.rows.length; i++) {
        const res = matchesQuery(this.rows[i], filter);
        if (res.matched) {
          matchIdx = i;
          posIdx = res.positionalIdx;
          break;
        }
      }
      if (matchIdx === -1) {
        if (!options.upsert) return [];
        const inserted: JsonRecord = {
          _id: crypto.randomBytes(12).toString('hex'),
          createdAt: new Date().toISOString(),
        };
        for (const [fk, fv] of Object.entries(filter || {})) {
          if (!fk.startsWith('$') && (typeof fv !== 'object' || fv === null)) {
            inserted[fk] = fv;
          }
        }
        if (update?.$setOnInsert && typeof update.$setOnInsert === 'object') {
          for (const [sk, sv] of Object.entries(update.$setOnInsert as JsonRecord)) {
            setByDot(inserted, sk, sv, -1);
          }
        }
        this.rows.push(inserted as TRow);
        matchIdx = this.rows.length - 1;
      }
      const target = this.rows[matchIdx];
      const before = clone(target);

      const directFields: JsonRecord = {};
      for (const [k, v] of Object.entries(update || {})) {
        if (k === '$inc' && v && typeof v === 'object') {
          for (const [incPath, delta] of Object.entries(v as Record<string, number>)) {
            incByDot(target, incPath, delta, posIdx);
          }
        } else if (k === '$set' && v && typeof v === 'object') {
          for (const [setPath, val] of Object.entries(v as JsonRecord)) {
            setByDot(target, setPath, val, posIdx);
          }
        } else if (k === '$setOnInsert') {
          // Handled on initial insert above
        } else {
          directFields[k] = v;
        }
      }
      for (const [k, v] of Object.entries(directFields)) {
        setByDot(target, k, v, posIdx);
      }
      (target as JsonRecord).updatedAt = new Date().toISOString();
      return [options.new ? target : before];
    }, true);
  }

  async deleteOne(filter: JsonRecord) {
    const idx = this.rows.findIndex((d) => matchesQuery(d, filter).matched);
    if (idx === -1) return { deletedCount: 0 };
    this.rows.splice(idx, 1);
    return { deletedCount: 1 };
  }

  async updateOne(filter: JsonRecord, update: JsonRecord) {
    await this.findOneAndUpdate(filter, update, { new: true });
    return { acknowledged: true, modifiedCount: 1 };
  }
}

function attachModel<TRow extends JsonRecord>(model: unknown, adapter: InMemoryModelAdapter<TRow>) {
  const target = model as {
    find: (...args: unknown[]) => unknown;
    findOne: (...args: unknown[]) => unknown;
    findById: (...args: unknown[]) => unknown;
    countDocuments: (...args: unknown[]) => unknown;
    aggregate: (...args: unknown[]) => unknown;
    create: (...args: unknown[]) => unknown;
    findOneAndUpdate: (...args: unknown[]) => unknown;
    deleteOne: (...args: unknown[]) => unknown;
    updateOne: (...args: unknown[]) => unknown;
  };
  target.find = (filter?: unknown) => adapter.find((filter ?? {}) as JsonRecord);
  target.findOne = (filter?: unknown) => adapter.findOne((filter ?? {}) as JsonRecord);
  target.findById = (id: unknown) => adapter.findById(String(id ?? ''));
  target.countDocuments = (filter?: unknown) => adapter.countDocuments((filter ?? {}) as JsonRecord);
  target.aggregate = () => adapter.aggregate();
  target.create = (input: unknown) => adapter.create(input as JsonRecord | JsonRecord[]);
  target.findOneAndUpdate = (f: unknown, u: unknown, o?: unknown) =>
    adapter.findOneAndUpdate(
      (f ?? {}) as JsonRecord,
      (u ?? {}) as JsonRecord,
      (o ?? {}) as { new?: boolean; upsert?: boolean },
    );
  target.deleteOne = (f: unknown) => adapter.deleteOne((f ?? {}) as JsonRecord);
  target.updateOne = (f: unknown, u: unknown) =>
    adapter.updateOne((f ?? {}) as JsonRecord, (u ?? {}) as JsonRecord);
}

async function runSuite() {
  // Import domain modules & models
  const { ProductModel } = await import('@/models/Product');
  const { OrderModel } = await import('@/models/Order');
  const { EmployeeModel } = await import('@/models/Employee');
  const { RoleModel } = await import('@/models/Role');
  const { AuditLogModel } = await import('@/models/AuditLog');
  const { CustomerModel } = await import('@/models/Customer');
  const { RateLimitModel } = await import('@/models/RateLimit');
  const { SettingModel } = await import('@/models/Setting');

  const productStore = new InMemoryModelAdapter<TestProductRow>('id');
  const orderStore = new InMemoryModelAdapter<TestOrderRow>('id');
  const employeeStore = new InMemoryModelAdapter('_id');
  const roleStore = new InMemoryModelAdapter('id');
  const auditStore = new InMemoryModelAdapter();
  const customerStore = new InMemoryModelAdapter('id');
  const rateStore = new InMemoryModelAdapter();
  const settingStore = new InMemoryModelAdapter();

  attachModel(ProductModel, productStore);
  attachModel(OrderModel, orderStore);
  attachModel(EmployeeModel, employeeStore);
  attachModel(RoleModel, roleStore);
  attachModel(AuditLogModel, auditStore);
  attachModel(CustomerModel, customerStore);
  attachModel(RateLimitModel, rateStore);
  attachModel(SettingModel, settingStore);

  // Seed QA Admin Owner Employee
  const adminEmployee = {
    _id: '656000000000000000000001',
    id: 'emp-qa-owner',
    name: 'QA Owner',
    email: 'qa-owner@marinecreatures.local',
    roleId: 'owner',
    status: 'active',
    sessionVersion: 1,
    customPermissions: [],
  };
  await employeeStore.create(adminEmployee);

  // Seed read-only Auditor Employee (no write/POR permissions)
  const auditorEmployee = {
    _id: '656000000000000000000002',
    id: 'emp-qa-auditor',
    name: 'QA Auditor',
    email: 'qa-auditor@marinecreatures.local',
    roleId: 'auditor',
    status: 'active',
    sessionVersion: 1,
    customPermissions: [],
  };
  await employeeStore.create(auditorEmployee);

  const { createEmployeeSessionToken, SESSION_COOKIE } = await import('@/lib/rbac/session');
  const adminToken = createEmployeeSessionToken(adminEmployee);
  const auditorToken = createEmployeeSessionToken(auditorEmployee);

  function makeReq(
    url: string,
    options: { method?: string; body?: unknown; asAdmin?: boolean; cookieToken?: string } = {},
  ): NextRequest {
    const headers = new Headers({ 'content-type': 'application/json' });
    if (options.cookieToken) {
      headers.set('cookie', `${SESSION_COOKIE}=${options.cookieToken}`);
    } else if (options.asAdmin) {
      headers.set('cookie', `${SESSION_COOKIE}=${adminToken}`);
    }
    return new NextRequest(new URL(url, 'http://localhost:3000'), {
      method: options.method || 'GET',
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
  }

  const catalogRoute = await import('@/app/api/admin/catalog/route');
  const inventoryRoute = await import('@/app/api/admin/inventory/route');
  const ordersRoute = await import('@/app/api/orders/route');
  const porRoute = await import('@/app/api/admin/orders/[id]/por-pricing/route');
  const pdfRoute = await import('@/app/api/admin/orders/[id]/invoice-pdf/route');
  const variantsLib = await import('@/lib/variants');
  const seoLib = await import('@/lib/seo/structuredData');
  const invoiceTokenLib = await import('@/lib/invoice-token');
  const promoLib = await import('@/lib/services/promotion-engine');

  const results: Array<{ id: string; name: string }> = [];
  async function runTest(id: string, name: string, fn: () => Promise<void> | void) {
    await fn();
    results.push({ id, name });
    console.log(`PASS [${id}] ${name}`);
  }

  // ── TEST A: Non-Variant Product Creation & Flow ─────────────────────────────
  await runTest('A', 'Non-variant single product creation, JSON-LD, and checkout flow', async () => {
    const res = await catalogRoute.POST(
      makeReq('/api/admin/catalog', {
        method: 'POST',
        asAdmin: true,
        body: {
          name: 'Refractometer Salinity Meter',
          slug: 'refractometer-salinity-meter',
          sku: 'SAL-MTR-01',
          category: 'hardware',
          price: 1899,
          priceOnRequest: false,
          stockCount: 5,
          inStock: true,
          hasVariants: false,
          shortDesc: 'Optical salinity tester',
          description: 'Precision ATC optical salinity tester for marine tanks.',
          images: ['/uploads/refractometer.jpg'],
        },
      }),
    );
    const json = await res.json();
    assert.equal(res.status, 201, json.error);
    assert.equal(json.data.hasVariants, false);
    assert.deepEqual(json.data.variants, []);
    assert.equal(variantsLib.hasProductVariants(json.data), false);
    assert.equal(variantsLib.getMarketplacePriceSummary(json.data).label, '₹1,899');

    const ld = seoLib.generateProductJsonLd(
      json.data,
      'https://www.marinecreatures.co.in/marketplace/refractometer-salinity-meter',
    ) as { sku: string; offers: { price?: number } };
    assert.equal(ld.sku, 'SAL-MTR-01');
    assert.equal(ld.offers.price, 1899);

    const ordRes = await ordersRoute.POST(
      makeReq('/api/orders', {
        method: 'POST',
        body: {
          customerName: 'Aarav Sen',
          phone: '9876500001',
          address: '12 Salt Lake',
          items: [{ id: 'refractometer-salinity-meter', quantity: 2, price: 1 }],
        },
      }),
    );
    const ordJson = await ordRes.json();
    assert.equal(ordRes.status, 201, ordJson.error);
    assert.equal(ordJson.data.totalAmount, 3798);

    const dbProd = productStore.rows.find((p) => p.id === 'refractometer-salinity-meter')!;
    assert.equal(dbProd.stockCount, 3);
  });

  // ── TEST B: Multi-Variant Product Creation ──────────────────────────────────
  await runTest('B', 'Multi-variant parent creation with 3 independent variants', async () => {
    const res = await catalogRoute.POST(
      makeReq('/api/admin/catalog', {
        method: 'POST',
        asAdmin: true,
        body: {
          name: 'AquaGlow LED Light',
          slug: 'aquaglow-led-light',
          category: 'lighting-tech',
          hasVariants: true,
          shortDesc: 'Programmable marine reef LED bar',
          description: 'Multi-length reef illumination fixture.',
          images: ['/uploads/aquaglow-main.jpg'],
          variants: [
            { id: '30-cm', name: '30 cm', sku: 'AG-30', priceType: 'standard', price: 1499, stock: 12, isActive: true, image: '/uploads/aquaglow-30.jpg' },
            { id: '60-cm', name: '60 cm', sku: 'AG-60', priceType: 'standard', price: 2499, stock: 8, isActive: true },
            { id: '90-cm', name: '90 cm', sku: 'AG-90', priceType: 'standard', price: 3499, stock: 3, isActive: true },
          ],
        },
      }),
    );
    const json = await res.json();
    assert.equal(res.status, 201, json.error);
    assert.equal(json.data.hasVariants, true);
    assert.equal(json.data.variants.length, 3);
    assert.equal(json.data.stockCount, 23);
    assert.equal(json.data.price, 1499);
    const priceSummary = variantsLib.getMarketplacePriceSummary(json.data);
    assert.equal(priceSummary.kind, 'range');
    assert.equal(priceSummary.label, '₹1,499 – ₹3,499');
  });

  // ── TEST C: Mixed Price + Price on Request (POR) Variants ───────────────────
  await runTest('C', 'Mixed fixed and Price on Request (POR) variants & settlement', async () => {
    const createRes = await catalogRoute.POST(
      makeReq('/api/admin/catalog', {
        method: 'POST',
        asAdmin: true,
        body: {
          name: 'Custom Titanium Chiller',
          slug: 'custom-titanium-chiller',
          category: 'hardware',
          hasVariants: true,
          shortDesc: 'Heavy-duty titanium aquarium chillers',
          description: 'Standard & industrial capacity chillers.',
          images: ['/uploads/chiller.jpg'],
          variants: [
            { id: '0-5-hp', name: '0.5 HP', sku: 'CHIL-05', priceType: 'standard', price: 28000, stock: 4, isActive: true },
            { id: 'custom-plant', name: 'Industrial 5 HP', sku: 'CHIL-IND', priceType: 'por', price: 999, stock: 2, isActive: true },
          ],
        },
      }),
    );
    const created = await createRes.json();
    assert.equal(createRes.status, 201, created.error);
    const porVar = created.data.variants.find((v: VariantTestRow) => v.id === 'custom-plant');
    assert.equal(porVar.priceType, 'por');
    assert.equal(porVar.priceOnRequest, true);
    assert.equal(porVar.price, 0);

    const summary = variantsLib.getMarketplacePriceSummary(created.data);
    assert.equal(summary.kind, 'starting_por');
    assert.equal(summary.label, 'From ₹28,000');
    assert.equal(summary.hasAnyPor, true);

    // Order the POR variant
    const ordRes = await ordersRoute.POST(
      makeReq('/api/orders', {
        method: 'POST',
        body: {
          customerName: 'Vikram Das',
          phone: '9876500002',
          address: 'Ballygunge',
          items: [{ id: 'custom-titanium-chiller__custom-plant', quantity: 1 }],
        },
      }),
    );
    const ord = await ordRes.json();
    assert.equal(ordRes.status, 201, ord.error);
    assert.equal(ord.data.hasUnresolvedPorItems, true);
    assert.equal(ord.data.items[0].pricingStatus, 'PENDING_POR');
    assert.equal(ord.data.items[0].variantName, 'Industrial 5 HP');
    assert.equal(ord.data.items[0].sku, 'CHIL-IND');

    // Invoice PDF must be blocked while POR pending
    const blockedPdf = await pdfRoute.GET(
      makeReq(`/api/admin/orders/${ord.data.id}/invoice-pdf`, { asAdmin: true }),
      { params: Promise.resolve({ id: ord.data.id }) },
    );
    assert.equal(blockedPdf.status, 409);

    // Settle POR price cleanly
    const settleRes = await porRoute.POST(
      makeReq(`/api/admin/orders/${ord.data.id}/por-pricing`, {
        method: 'POST',
        asAdmin: true,
        body: {
          items: [{ id: 'custom-titanium-chiller__custom-plant', agreedUnitPrice: 115000 }],
          pricedBy: 'QA Owner',
        },
      }),
      { params: Promise.resolve({ id: ord.data.id }) },
    );
    assert.equal(settleRes.status, 200);
    const updatedOrder = orderStore.rows.find((o) => o.id === ord.data.id)!;
    assert.equal(updatedOrder.hasUnresolvedPorItems, false);
    assert.equal(updatedOrder.items[0].sku, 'CHIL-IND');
    assert.equal(updatedOrder.items[0].variantName, 'Industrial 5 HP');
  });

  // ── TEST D: Variant SKU Uniqueness ──────────────────────────────────────────
  await runTest('D', 'SKU uniqueness across empty, sibling, parent, and cross-product collisions', async () => {
    const emptySku = await catalogRoute.POST(
      makeReq('/api/admin/catalog', {
        method: 'POST',
        asAdmin: true,
        body: {
          name: 'Bad Variant Product',
          slug: 'bad-var-1',
          category: 'hardware',
          hasVariants: true,
          variants: [{ id: 's', name: 'Small', sku: '  ', priceType: 'standard', price: 100, stock: 1 }],
        },
      }),
    );
    assert.equal(emptySku.status, 400);

    const siblingDup = await catalogRoute.POST(
      makeReq('/api/admin/catalog', {
        method: 'POST',
        asAdmin: true,
        body: {
          name: 'Bad Variant Product 2',
          slug: 'bad-var-2',
          category: 'hardware',
          hasVariants: true,
          variants: [
            { id: 'v1', name: 'V1', sku: 'DUP-1', priceType: 'standard', price: 100, stock: 1 },
            { id: 'v2', name: 'V2', sku: 'dup-1', priceType: 'standard', price: 200, stock: 1 },
          ],
        },
      }),
    );
    assert.equal(siblingDup.status, 400);

    const parentColl = await catalogRoute.POST(
      makeReq('/api/admin/catalog', {
        method: 'POST',
        asAdmin: true,
        body: {
          name: 'Bad Variant Product 3',
          slug: 'bad-var-3',
          sku: 'P-100',
          category: 'hardware',
          hasVariants: true,
          variants: [{ id: 'v1', name: 'V1', sku: 'p-100', priceType: 'standard', price: 100, stock: 1 }],
        },
      }),
    );
    assert.equal(parentColl.status, 400);

    const crossColl = await catalogRoute.POST(
      makeReq('/api/admin/catalog', {
        method: 'POST',
        asAdmin: true,
        body: {
          name: 'Cross Product SKU Collision',
          slug: 'bad-var-4',
          category: 'hardware',
          hasVariants: true,
          variants: [{ id: 'v1', name: '30 cm', sku: 'ag-30', priceType: 'standard', price: 500, stock: 2 }],
        },
      }),
    );
    assert.equal(crossColl.status, 409);
  });

  // ── TEST E: Variant Image Switching & Fallback ──────────────────────────────
  await runTest('E', 'Variant custom image display and fallback to parent image', async () => {
    const aqua = productStore.rows.find((p) => p.id === 'aquaglow-led-light')!;
    assert.equal(variantsLib.resolveVariantImage(aqua, aqua.variants[0]), '/uploads/aquaglow-30.jpg');
    assert.equal(variantsLib.resolveVariantImage(aqua, aqua.variants[1]), '/uploads/aquaglow-main.jpg');

    const ld30 = seoLib.generateProductJsonLd(
      aqua as unknown as Parameters<typeof seoLib.generateProductJsonLd>[0],
      'https://www.marinecreatures.co.in/marketplace/aquaglow-led-light',
      '30-cm',
    ) as { image: string[] };
    assert.ok(ld30.image[0].endsWith('/uploads/aquaglow-30.jpg'));
  });

  // ── TEST F: Independent Stock & Partial OOS ─────────────────────────────────
  await runTest('F', 'Independent variant out-of-stock keeps parent active and siblings purchasable', async () => {
    const patchRes = await inventoryRoute.PATCH(
      makeReq('/api/admin/inventory', {
        method: 'PATCH',
        asAdmin: true,
        body: { id: 'aquaglow-led-light', variantId: '30-cm', stock: 0 },
      }),
    );
    assert.equal(patchRes.status, 200);
    const updated = productStore.rows.find((p) => p.id === 'aquaglow-led-light')!;
    assert.equal(variantsLib.isVariantPurchasable(updated, updated.variants[0]), false);
    assert.equal(variantsLib.isVariantPurchasable(updated, updated.variants[1]), true);
    assert.equal(updated.inStock, true);
    assert.equal(updated.stockCount, 11);

    // Restore 30-cm back to 12 for subsequent tests
    await inventoryRoute.PATCH(
      makeReq('/api/admin/inventory', {
        method: 'PATCH',
        asAdmin: true,
        body: { id: 'aquaglow-led-light', variantId: '30-cm', stock: 12 },
      }),
    );
  });

  // ── TEST G: Inactive Variant Handling ───────────────────────────────────────
  await runTest('G', 'Inactive variants hidden from storefront, excluded from stock, and blocked on checkout', async () => {
    await inventoryRoute.PATCH(
      makeReq('/api/admin/inventory', {
        method: 'PATCH',
        asAdmin: true,
        body: { id: 'aquaglow-led-light', variantId: '90-cm', isActive: false },
      }),
    );
    const aqua = productStore.rows.find((p) => p.id === 'aquaglow-led-light')!;
    const activeVars = variantsLib.getActiveVariants(aqua);
    assert.equal(activeVars.length, 2);
    assert.equal(activeVars.some((v: VariantTestRow) => v.id === '90-cm'), false);
    assert.equal(aqua.stockCount, 20); // 12 + 8, excluding inactive 90-cm

    const blockedRes = await ordersRoute.POST(
      makeReq('/api/orders', {
        method: 'POST',
        body: {
          customerName: 'Test Buyer',
          phone: '9876500003',
          address: 'Park Street',
          items: [{ id: 'aquaglow-led-light__90-cm', quantity: 1 }],
        },
      }),
    );
    assert.equal(blockedRes.status, 400);
  });

  // ── TEST H: Storefront Variant Selection Guard ──────────────────────────────
  await runTest('H', 'Storefront & API require explicit active variant selection for multi-variant parents', async () => {
    const noVariantOrder = await ordersRoute.POST(
      makeReq('/api/orders', {
        method: 'POST',
        body: {
          customerName: 'Test Buyer',
          phone: '9876500004',
          address: 'Park Street',
          items: [{ id: 'aquaglow-led-light', quantity: 1 }],
        },
      }),
    );
    assert.equal(noVariantOrder.status, 400);

    // Cross-parent variant substitution / mismatched composite ID must be rejected (400)
    const substitutedParentOrder = await ordersRoute.POST(
      makeReq('/api/orders', {
        method: 'POST',
        body: {
          customerName: 'Security Test',
          phone: '9876500099',
          address: 'Salt Lake',
          items: [
            {
              id: 'refractometer-salinity-meter',
              variantId: '30-cm',
              quantity: 1,
            },
          ],
        },
      }),
    );
    assert.equal(substitutedParentOrder.status, 400);

    const mismatchedCompositeOrder = await ordersRoute.POST(
      makeReq('/api/orders', {
        method: 'POST',
        body: {
          customerName: 'Security Test 2',
          phone: '9876500098',
          address: 'Salt Lake',
          items: [
            {
              id: 'aquaglow-led-light__30-cm',
              parentProductId: 'refractometer-salinity-meter',
              variantId: '30-cm',
              quantity: 1,
            },
          ],
        },
      }),
    );
    assert.equal(mismatchedCompositeOrder.status, 400);

    // Unauthorized PATCH/POST admin endpoints fail 401
    const unauthCatalogPost = await catalogRoute.POST(
      makeReq('/api/admin/catalog', {
        method: 'POST',
        body: { name: 'Hacker Product', category: 'hardware', price: 1 },
      }),
    );
    assert.equal(unauthCatalogPost.status, 401);

    // Forged session cookie must fail 401
    const forgedCatalogPost = await catalogRoute.POST(
      makeReq('/api/admin/catalog', {
        method: 'POST',
        cookieToken: 'eyJmb3JnZWQiOnRydWV9.fake_hmac_signature',
        body: { name: 'Forged Product', category: 'hardware', price: 1 },
      }),
    );
    assert.equal(forgedCatalogPost.status, 401);

    // Read-only Auditor employee must be blocked 403 on write/mutation routes
    const auditorCatalogPost = await catalogRoute.POST(
      makeReq('/api/admin/catalog', {
        method: 'POST',
        cookieToken: auditorToken,
        body: { name: 'Unauthorized Auditor Product', category: 'hardware', price: 1 },
      }),
    );
    assert.equal(auditorCatalogPost.status, 403);

    const auditorInventoryPatch = await inventoryRoute.PATCH(
      makeReq('/api/admin/inventory', {
        method: 'PATCH',
        cookieToken: auditorToken,
        body: { id: 'aquaglow-led-light', variantId: '30-cm', stock: 99 },
      }),
    );
    assert.equal(auditorInventoryPatch.status, 403);

    const auditorPorPost = await porRoute.POST(
      makeReq(`/api/admin/orders/${orderStore.rows[0].id}/por-pricing`, {
        method: 'POST',
        cookieToken: auditorToken,
        body: { items: [{ id: 'custom-titanium-chiller__custom-plant', agreedUnitPrice: 999 }] },
      }),
      { params: Promise.resolve({ id: orderStore.rows[0].id }) },
    );
    assert.equal(auditorPorPost.status, 403);

    // Updating order fulfillment via PATCH cannot mutate historical order items/prices
    const patchFulfillment = await ordersRoute.PATCH(
      makeReq('/api/orders', {
        method: 'PATCH',
        asAdmin: true,
        body: {
          id: orderStore.rows[0].id,
          currentStep: 'quarantine',
          totalAmount: 1,
          items: [{ id: 'tampered', price: 1, quantity: 99 }],
        },
      }),
    );
    assert.equal(patchFulfillment.status, 200);
    assert.equal(orderStore.rows[0].totalAmount, 3798);
    assert.equal(orderStore.rows[0].items[0].id, 'refractometer-salinity-meter');

    // Out-of-stock variant is rejected from purchase while sibling remains purchasable
    const aqua = productStore.rows.find((p) => p.id === 'aquaglow-led-light')!;
    assert.equal(variantsLib.isVariantPurchasable(aqua, aqua.variants[0]), true);
    assert.equal(variantsLib.isVariantPurchasable(aqua, aqua.variants[2]), false); // 90-cm inactive
  });

  // ── TEST I: Cart Separation & Promotion Eligibility ─────────────────────────
  await runTest('I', 'Cart composite variant IDs isolate line items & preserve promotion eligibility', async () => {
    const k30 = variantsLib.buildCompositeCartItemId('aquaglow-led-light', '30-cm');
    const k60 = variantsLib.buildCompositeCartItemId('aquaglow-led-light', '60-cm');
    assert.notEqual(k30, k60);
    assert.deepEqual(variantsLib.parseCompositeCartItemId(k30), {
      parentId: 'aquaglow-led-light',
      variantId: '30-cm',
    });
    assert.equal(
      promoLib.evaluateItemEligibility(
        { id: k30, name: 'AquaGlow LED Light — 30 cm', price: 1499, quantity: 1, category: 'lighting-tech' },
        { includedProductIds: ['aquaglow-led-light'] },
      ),
      true,
    );
  });

  // ── TEST J & K: Atomic Reservation, Tampering, Oversell Rollback, Race, Idempotency & Snapshot ─
  let aquaOrderId = '';
  await runTest('J', 'Atomic multi-variant stock decrement, rollback, concurrency race, and idempotency', async () => {
    // 1. Multi-variant order with tampered prices
    const res = await ordersRoute.POST(
      makeReq('/api/orders', {
        method: 'POST',
        body: {
          customerName: 'Riya Chatterjee',
          phone: '9876500005',
          address: '44 Lake Road',
          idempotencyKey: 'idemp-aquaglow-001',
          items: [
            { id: 'aquaglow-led-light__30-cm', quantity: 2, price: 1 },
            { id: 'aquaglow-led-light__60-cm', quantity: 1, price: 2 },
          ],
        },
      }),
    );
    const json = await res.json();
    assert.equal(res.status, 201, json.error);
    aquaOrderId = json.data.id;
    assert.equal(json.data.totalAmount, 1499 * 2 + 2499 * 1);

    let aqua = productStore.rows.find((p) => p.id === 'aquaglow-led-light')!;
    assert.equal(aqua.variants.find((v) => v.id === '30-cm')?.stock, 10);
    assert.equal(aqua.variants.find((v) => v.id === '60-cm')?.stock, 7);

    // 2. Idempotent retry must NOT double decrement
    const retryRes = await ordersRoute.POST(
      makeReq('/api/orders', {
        method: 'POST',
        body: {
          customerName: 'Riya Chatterjee',
          phone: '9876500005',
          address: '44 Lake Road',
          idempotencyKey: 'idemp-aquaglow-001',
          items: [
            { id: 'aquaglow-led-light__30-cm', quantity: 2 },
            { id: 'aquaglow-led-light__60-cm', quantity: 1 },
          ],
        },
      }),
    );
    const retryJson = await retryRes.json();
    assert.equal(retryRes.status, 200);
    assert.equal(retryJson.idempotent, true);
    aqua = productStore.rows.find((p) => p.id === 'aquaglow-led-light')!;
    assert.equal(aqua.variants.find((v) => v.id === '30-cm')?.stock, 10);

    // 3. Multi-item partial oversell -> atomic rollback guarantees ZERO leaked decrement
    const oversellRes = await ordersRoute.POST(
      makeReq('/api/orders', {
        method: 'POST',
        body: {
          customerName: 'Oversell Test',
          phone: '9876500006',
          address: 'New Town',
          items: [
            { id: 'aquaglow-led-light__30-cm', quantity: 3 },
            { id: 'aquaglow-led-light__60-cm', quantity: 99 },
          ],
        },
      }),
    );
    assert.equal(oversellRes.status, 409);
    aqua = productStore.rows.find((p) => p.id === 'aquaglow-led-light')!;
    assert.equal(aqua.variants.find((v) => v.id === '30-cm')?.stock, 10);
    assert.equal(aqua.variants.find((v) => v.id === '60-cm')?.stock, 7);

    // 4. Concurrency race: two parallel buyers each buying 6 from 7 stock -> exactly 1 succeeds, 1 fails
    const [race1, race2] = await Promise.all([
      ordersRoute.POST(
        makeReq('/api/orders', {
          method: 'POST',
          body: {
            customerName: 'Race 1',
            phone: '9876500007',
            address: 'Salt Lake',
            items: [{ id: 'aquaglow-led-light__60-cm', quantity: 6 }],
          },
        }),
      ),
      ordersRoute.POST(
        makeReq('/api/orders', {
          method: 'POST',
          body: {
            customerName: 'Race 2',
            phone: '9876500008',
            address: 'Salt Lake',
            items: [{ id: 'aquaglow-led-light__60-cm', quantity: 6 }],
          },
        }),
      ),
    ]);
    const statuses = [race1.status, race2.status].sort();
    assert.deepEqual(statuses, [201, 409]);
    aqua = productStore.rows.find((p) => p.id === 'aquaglow-led-light')!;
    assert.equal(aqua.variants.find((v) => v.id === '60-cm')?.stock, 1);
  });

  await runTest('K', 'Order variant snapshot immutability and variant deletion protection', async () => {
    const savedOrder = orderStore.rows.find((o) => o.id === aquaOrderId)!;
    assert.equal(savedOrder.items[0].parentProductId, 'aquaglow-led-light');
    assert.equal(savedOrder.items[0].variantId, '30-cm');
    assert.equal(savedOrder.items[0].variantName, '30 cm');
    assert.equal(savedOrder.items[0].sku, 'AG-30');
    assert.equal(savedOrder.items[0].image, '/uploads/aquaglow-30.jpg');

    // Attempt to remove '30-cm' (referenced in savedOrder) -> blocked 409
    const aqua = productStore.rows.find((p) => p.id === 'aquaglow-led-light')!;
    const delReferenced = await catalogRoute.PATCH(
      makeReq('/api/admin/catalog', {
        method: 'PATCH',
        asAdmin: true,
        body: {
          id: 'aquaglow-led-light',
          hasVariants: true,
          variants: aqua.variants.filter((v) => v.id !== '30-cm'),
        },
      }),
    );
    assert.equal(delReferenced.status, 409);

    // Updating variant price/name does NOT mutate existing order history
    const updatePrice = await catalogRoute.PATCH(
      makeReq('/api/admin/catalog', {
        method: 'PATCH',
        asAdmin: true,
        body: {
          id: 'aquaglow-led-light',
          hasVariants: true,
          variants: aqua.variants.map((v) =>
            v.id === '30-cm' ? { ...v, name: '30 cm V2', price: 1799 } : v,
          ),
        },
      }),
    );
    assert.equal(updatePrice.status, 200);
    const unchangedOrder = orderStore.rows.find((o) => o.id === aquaOrderId)!;
    assert.equal(unchangedOrder.items[0].price, 1499);
    assert.equal(unchangedOrder.items[0].variantName, '30 cm');
  });

  // ── TEST L: Real Invoice PDF + Customer Invoice Serializer ──────────────────
  await runTest('L', 'Invoice serialization & real React-PDF generation with Product | Variant | SKU columns', async () => {
    const savedOrder = orderStore.rows.find((o) => o.id === aquaOrderId)!;
    const serialized = invoiceTokenLib.serializeCustomerInvoice(savedOrder);
    assert.equal(serialized.items[0].variantName, '30 cm');
    assert.equal(serialized.items[0].sku, 'AG-30');
    assert.equal(serialized.items[0].product.sku, 'AG-30');

    const pdfRes = await pdfRoute.GET(
      makeReq(`/api/admin/orders/${aquaOrderId}/invoice-pdf`, { asAdmin: true }),
      { params: Promise.resolve({ id: aquaOrderId }) },
    );
    assert.equal(pdfRes.status, 200);
    assert.equal(pdfRes.headers.get('content-type'), 'application/pdf');
    const pdfBuf = Buffer.from(await pdfRes.arrayBuffer());
    assert.ok(pdfBuf.subarray(0, 5).toString('utf8') === '%PDF-');
    assert.ok(pdfBuf.byteLength > 2000);

    // Also render InvoicePDFDocument directly with legacy pre-variant item shape to prove backward compatibility
    const { InvoicePDFDocument } = await import('@/lib/invoice-pdf-template');
    const legacyOrderPayload: Parameters<typeof InvoicePDFDocument>[0]['order'] = {
      id: 'MC-LEGACY-1',
      customerName: 'Legacy Buyer',
      phone: '9000000000',
      address: 'Kolkata',
      city: 'Kolkata',
      pincode: '700001',
      totalAmount: 6000,
      items: [{ name: 'Nemo Light — E450', price: 6000, quantity: 1, categoryLabel: 'Lighting' }],
    };
    const legacyPdf = await renderToBuffer(
      React.createElement(InvoicePDFDocument, {
        order: legacyOrderPayload,
      }) as unknown as React.ReactElement<Record<string, unknown>>,
    );
    assert.ok(Buffer.from(legacyPdf).subarray(0, 5).toString('utf8') === '%PDF-');
  });

  // ── TEST M: Parent Stock Override Prevention ────────────────────────────────
  await runTest('M', 'Parent stock direct override blocked on multi-variant products', async () => {
    const res = await inventoryRoute.PATCH(
      makeReq('/api/admin/inventory', {
        method: 'PATCH',
        asAdmin: true,
        body: { id: 'aquaglow-led-light', stockCount: 99 },
      }),
    );
    assert.equal(res.status, 400);
  });

  // ── TEST N: Legacy Static Products Compatibility ────────────────────────────
  await runTest('N', 'Legacy static multi-variant products remain purchasable without DB migration', async () => {
    const legacyOrder = await ordersRoute.POST(
      makeReq('/api/orders', {
        method: 'POST',
        body: {
          customerName: 'Legacy Customer',
          phone: '9876500009',
          address: 'Ballygunge',
          items: [{ id: 'nemo-extreme-led__e450', quantity: 1 }],
        },
      }),
    );
    const json = await legacyOrder.json();
    assert.equal(legacyOrder.status, 201, json.error);
    assert.equal(json.data.totalAmount, 6000);
    assert.equal(json.data.items[0].variantId, 'e450');
  });

  // ── TEST O: Search & Duplicate by Variant SKU ───────────────────────────────
  await runTest('O', 'Catalog & Inventory search by variant SKU and safe duplicate SKU isolation', async () => {
    const searchCat = await catalogRoute.GET(
      makeReq('/api/admin/catalog?search=AG-60', { asAdmin: true }),
    );
    const catJson = await searchCat.json();
    assert.equal(catJson.count, 1);
    assert.equal(catJson.data[0].id, 'aquaglow-led-light');

    const searchInv = await inventoryRoute.GET(
      makeReq('/api/admin/inventory?search=CHIL-IND', { asAdmin: true }),
    );
    const invJson = await searchInv.json();
    assert.equal(invJson.total, 1);
    assert.equal(invJson.data[0].id, 'custom-titanium-chiller');

    // Unauthorized request must fail 401
    const unauthInv = await inventoryRoute.GET(makeReq('/api/admin/inventory'));
    assert.equal(unauthInv.status, 401);

    // Duplicate creates collision-free variant SKUs
    const dupRes = await catalogRoute.PATCH(
      makeReq('/api/admin/catalog', {
        method: 'PATCH',
        asAdmin: true,
        body: { id: 'aquaglow-led-light', action: 'duplicate' },
      }),
    );
    const dupJson = await dupRes.json();
    assert.equal(dupRes.status, 201, dupJson.error);
    assert.ok(dupJson.data.variants[0].sku.includes('-COPY-'));
    assert.notEqual(dupJson.data.variants[0].sku, 'AG-30');
  });

  // ── TEST P: SEO Structured Data & Copy Compliance ───────────────────────────
  await runTest('P', 'SEO structured data emits AggregateOffer/Offer accurately with zero POR price fabrication', async () => {
    const aqua = productStore.rows.find((p) => p.id === 'aquaglow-led-light')!;
    const parentLd = seoLib.generateProductJsonLd(
      aqua as unknown as Parameters<typeof seoLib.generateProductJsonLd>[0],
      'https://www.marinecreatures.co.in/marketplace/aquaglow-led-light',
    ) as { offers: Record<string, unknown> };
    assert.equal(parentLd.offers['@type'], 'AggregateOffer');
    assert.equal(parentLd.offers.lowPrice, 1799);
    assert.equal(parentLd.offers.highPrice, 2499);
    assert.equal(parentLd.offers.offerCount, 2); // excludes inactive 90-cm

    const chiller = productStore.rows.find((p) => p.id === 'custom-titanium-chiller')!;
    const porLd = seoLib.generateProductJsonLd(
      chiller as unknown as Parameters<typeof seoLib.generateProductJsonLd>[0],
      'https://www.marinecreatures.co.in/marketplace/custom-titanium-chiller',
      'custom-plant',
    ) as { sku: string; offers: Record<string, unknown> };
    assert.equal(porLd.sku, 'CHIL-IND');
    assert.equal('price' in porLd.offers, false);
    assert.ok(porLd.offers.priceSpecification);

    // Verify public storefront copy files do not introduce the banned term
    const publicFiles = [
      'components/marketplace/ProductCard.tsx',
      'components/marketplace/ProductDetailView.tsx',
      'components/marketplace/MarketplaceClient.tsx',
      'lib/variants.ts',
      'lib/seo/structuredData.ts',
    ];
    for (const rel of publicFiles) {
      const text = fs.readFileSync(path.join(process.cwd(), rel), 'utf8');
      assert.equal(/\bcorals?\b/i.test(text), false, `Found banned terminology in ${rel}`);
    }
  });

  // ── TEST Q: Component Export & Contract Sanity ──────────────────────────────
  await runTest('Q', 'Admin & Storefront UI module exports load cleanly', async () => {
    const varMgr = await import('@/components/admin/variants/VariantManagerSection');
    const invPanel = await import('@/components/admin/variants/CatalogInventoryPanel');
    assert.equal(typeof varMgr.VariantManagerSection, 'function');
    assert.equal(typeof invPanel.CatalogInventoryPanel, 'function');
  });

  console.log(`\nALL ${results.length} TEST GROUPS (A-Q) PASSED CLEANLY.`);
}

runSuite().catch((err) => {
  console.error('TEST SUITE FAILED:', err);
  process.exit(1);
});
