import {
  SaveCodecError,
  formatSaveTooLargeCodecMessage,
  resolveMaxDecompressedBytes,
} from './errors.js';
import { isDangerousKey, isPlainObject } from './sanitize.js';
import type { SaveCodecOptions } from '../types.js';

export const NRBF_WIRE_META = Symbol.for('yumeshelf.nrbfWireMeta');

export interface NrbfWireMeta {
  readonly kind: 'nrbf' | 'finfo';
  readonly rawBuffer: Buffer;
}

const MAX_DEPTH = 128;
const MAX_RECORDS = 100_000;
const MAX_ARRAY_LENGTH = 1_000_000;
const MAX_TOTAL_ARRAY_ELEMENTS = 4_000_000;
const MAX_EXPANDED_NODES = 4_000_000;
const MAX_STRING_BYTES = 16 * 1024 * 1024;

// MS-NRBF RecordTypeEnum (0x00 - 0x11)
const RecordType = {
  SerializedStreamHeader: 0x00,
  ClassWithId: 0x01,
  SystemClassWithMembers: 0x02,
  ClassWithMembers: 0x03,
  SystemClassWithMembersAndTypes: 0x04,
  ClassWithMembersAndTypes: 0x05,
  BinaryObjectString: 0x06,
  BinaryArray: 0x07,
  MemberPrimitiveTyped: 0x08,
  MemberReference: 0x09,
  ObjectNull: 0x0a,
  MessageEnd: 0x0b,
  BinaryLibrary: 0x0c,
  ObjectNullMultiple256: 0x0d,
  ObjectNullMultiple: 0x0e,
  ArraySinglePrimitive: 0x0f,
  ArraySingleObject: 0x10,
  ArraySingleString: 0x11,
} as const;

// MS-NRBF BinaryTypeEnum (0 - 7)
const BinaryType = {
  Primitive: 0,
  String: 1,
  Object: 2,
  SystemClass: 3,
  Class: 4,
  ObjectArray: 5,
  StringArray: 6,
  PrimitiveArray: 7,
} as const;

// MS-NRBF PrimitiveTypeEnum inline minimum byte widths (fail-closed)
const INLINE_PRIMITIVE_MIN_BYTES = new Map<number, number>([
  [1, 1], // Boolean
  [2, 1], // Byte
  [3, 1], // Char (UTF-8, 1-4 bytes)
  [5, 1], // Decimal (LengthPrefixedString)
  [6, 8], // Double
  [7, 2], // Int16
  [8, 4], // Int32
  [9, 8], // Int64
  [10, 1], // SByte
  [11, 4], // Single
  [12, 8], // TimeSpan
  [13, 8], // DateTime
  [14, 2], // UInt16
  [15, 4], // UInt32
  [16, 8], // UInt64
]);

const PrimitiveType = {
  Boolean: 1,
  Byte: 2,
  Char: 3,
  Decimal: 5,
  Double: 6,
  Int16: 7,
  Int32: 8,
  Int64: 9,
  SByte: 10,
  Single: 11,
  TimeSpan: 12,
  DateTime: 13,
  UInt16: 14,
  UInt32: 15,
  UInt64: 16,
} as const;

const BinaryArrayType = {
  Single: 0,
  Jagged: 1,
  Rectangular: 2,
  SingleOffset: 3,
  JaggedOffset: 4,
  RectangularOffset: 5,
} as const;

function hexByte(val: number): string {
  return `0x${(val & 0xff).toString(16).padStart(2, '0')}`;
}

function getInlinePrimitiveMinBytes(
  primitiveType: number,
  offset: number,
  recordType: number,
  objectId?: number
): number {
  const minBytes = INLINE_PRIMITIVE_MIN_BYTES.get(primitiveType);
  if (minBytes === undefined) {
    const idCtx = objectId !== undefined ? `, objectId ${objectId}` : '';
    throw new SaveCodecError(
      `Unsupported or non-inline PrimitiveTypeEnum ${primitiveType} at offset ${offset} (recordType ${hexByte(recordType)}${idCtx})`,
      'PARSE_FAILED'
    );
  }
  return minBytes;
}

interface BinaryLibraryRecord {
  recordType: typeof RecordType.BinaryLibrary;
  libraryId: number;
  libraryName: string;
}

interface StreamHeaderRecord {
  recordType: typeof RecordType.SerializedStreamHeader;
  rootId: number;
  headerId: number;
  majorVersion: number;
  minorVersion: number;
}

type AdditionalTypeInfo =
  | { kind: 'none' }
  | { kind: 'primitive'; primitiveType: number }
  | { kind: 'systemClass'; className: string }
  | { kind: 'class'; typeName: string; libraryId: number }
  | { kind: 'primitiveArray'; primitiveType: number };

interface MemberTypeInfo {
  binaryTypes: number[];
  additionalInfos: AdditionalTypeInfo[];
}

interface PrimitiveValueAst {
  primitiveType: number;
  value: boolean | number | string | bigint;
  rawBytes: Buffer | null;
  projectedValue?: boolean | number | string;
}

type MemberSlotAst =
  | { kind: 'primitive'; data: PrimitiveValueAst }
  | { kind: 'record'; record: ValueRecordAst };

interface ClassRecordAst {
  recordType:
    | typeof RecordType.ClassWithId
    | typeof RecordType.SystemClassWithMembers
    | typeof RecordType.ClassWithMembers
    | typeof RecordType.SystemClassWithMembersAndTypes
    | typeof RecordType.ClassWithMembersAndTypes;
  leadingLibraries: BinaryLibraryRecord[];
  objectId: number;
  metadataId?: number;
  className: string;
  memberNames: string[];
  memberTypeInfo?: MemberTypeInfo;
  libraryId?: number;
  members: MemberSlotAst[];
}

interface BinaryObjectStringAst {
  recordType: typeof RecordType.BinaryObjectString;
  leadingLibraries: BinaryLibraryRecord[];
  objectId: number;
  value: string;
  rawStringBytes: Buffer | null;
}

interface BinaryArrayAst {
  recordType: typeof RecordType.BinaryArray;
  leadingLibraries: BinaryLibraryRecord[];
  objectId: number;
  binaryArrayType: number;
  rank: number;
  lengths: number[];
  lowerBounds?: number[];
  typeEnum: number;
  additionalInfo: AdditionalTypeInfo;
  totalElements: number;
  primitiveElements?: PrimitiveValueAst[];
  recordElements?: ValueRecordAst[];
}

interface ArraySinglePrimitiveAst {
  recordType: typeof RecordType.ArraySinglePrimitive;
  leadingLibraries: BinaryLibraryRecord[];
  objectId: number;
  length: number;
  primitiveType: number;
  elements: PrimitiveValueAst[];
}

interface ArraySingleObjectAst {
  recordType: typeof RecordType.ArraySingleObject;
  leadingLibraries: BinaryLibraryRecord[];
  objectId: number;
  length: number;
  elements: ValueRecordAst[];
}

interface ArraySingleStringAst {
  recordType: typeof RecordType.ArraySingleString;
  leadingLibraries: BinaryLibraryRecord[];
  objectId: number;
  length: number;
  elements: ValueRecordAst[];
}

interface MemberPrimitiveTypedAst {
  recordType: typeof RecordType.MemberPrimitiveTyped;
  leadingLibraries: BinaryLibraryRecord[];
  data: PrimitiveValueAst;
}

interface MemberReferenceAst {
  recordType: typeof RecordType.MemberReference;
  leadingLibraries: BinaryLibraryRecord[];
  idRef: number;
}

interface ObjectNullAst {
  recordType: typeof RecordType.ObjectNull;
  leadingLibraries: BinaryLibraryRecord[];
}

interface ObjectNullMultiple256Ast {
  recordType: typeof RecordType.ObjectNullMultiple256;
  leadingLibraries: BinaryLibraryRecord[];
  nullCount: number;
}

interface ObjectNullMultipleAst {
  recordType: typeof RecordType.ObjectNullMultiple;
  leadingLibraries: BinaryLibraryRecord[];
  nullCount: number;
}

type ObjectRecordAst =
  | ClassRecordAst
  | BinaryObjectStringAst
  | BinaryArrayAst
  | ArraySinglePrimitiveAst
  | ArraySingleObjectAst
  | ArraySingleStringAst;

type ValueRecordAst =
  | ObjectRecordAst
  | MemberPrimitiveTypedAst
  | MemberReferenceAst
  | ObjectNullAst
  | ObjectNullMultiple256Ast
  | ObjectNullMultipleAst;

type TopLevelRecordAst = ValueRecordAst | BinaryLibraryRecord;

interface NrbfStreamAst {
  header: StreamHeaderRecord;
  records: TopLevelRecordAst[];
  trailingLibraries: BinaryLibraryRecord[];
  objectsById: Map<number, ObjectRecordAst>;
  classMetaById: Map<number, ClassRecordAst>;
  maxObjectId: number;
}

function getUtf8CharByteLength(leadByte: number): number {
  if ((leadByte & 0x80) === 0) return 1;
  if ((leadByte & 0xe0) === 0xc0) return 2;
  if ((leadByte & 0xf0) === 0xe0) return 3;
  if ((leadByte & 0xf8) === 0xf0) return 4;
  return -1;
}

function projectPrimitiveValue(data: PrimitiveValueAst): boolean | number | string {
  const { primitiveType, value } = data;
  if (primitiveType === PrimitiveType.Int64) {
    const big = typeof value === 'bigint' ? value : BigInt(value);
    if (big >= BigInt(Number.MIN_SAFE_INTEGER) && big <= BigInt(Number.MAX_SAFE_INTEGER)) {
      return Number(big);
    }
    return big.toString();
  }
  if (primitiveType === PrimitiveType.UInt64) {
    const big = typeof value === 'bigint' ? value : BigInt(value);
    if (big <= BigInt(Number.MAX_SAFE_INTEGER)) {
      return Number(big);
    }
    return big.toString();
  }
  if (primitiveType === PrimitiveType.DateTime || primitiveType === PrimitiveType.TimeSpan) {
    return typeof value === 'bigint' ? value.toString() : String(value);
  }
  return value as boolean | number | string;
}

function isInt64String(s: string): boolean {
  return /^-?\d+$/.test(s);
}

function isUInt64String(s: string): boolean {
  return /^\d+$/.test(s);
}

class NrbfReader {
  private readonly buf: Buffer;
  private offset = 0;
  private recordCount = 0;
  private totalArrayElements = 0;
  private readonly objectsById = new Map<number, ObjectRecordAst>();
  private readonly classMetaById = new Map<number, ClassRecordAst>();
  private maxObjectId = 0;

  constructor(buf: Buffer) {
    this.buf = buf;
  }

  private parseError(
    message: string,
    recordType?: number,
    objectId?: number
  ): SaveCodecError {
    const parts: string[] = [`offset ${this.offset}`];
    if (recordType !== undefined) {
      parts.push(`recordType ${hexByte(recordType)}`);
    }
    if (objectId !== undefined) {
      parts.push(`objectId ${objectId}`);
    }
    return new SaveCodecError(`${message} (${parts.join(', ')})`, 'PARSE_FAILED');
  }

  private ensureAvailable(byteCount: number, label: string, recordType?: number, objectId?: number): void {
    if (byteCount < 0 || byteCount > this.buf.length - this.offset) {
      throw this.parseError(
        `Unexpected EOF reading ${label} (needed ${byteCount} bytes, remaining ${Math.max(0, this.buf.length - this.offset)})`,
        recordType,
        objectId
      );
    }
  }

  private readUInt8(label: string, recordType?: number, objectId?: number): number {
    this.ensureAvailable(1, label, recordType, objectId);
    const val = this.buf.readUInt8(this.offset);
    this.offset += 1;
    return val;
  }

  private readInt32LE(label: string, recordType?: number, objectId?: number): number {
    this.ensureAvailable(4, label, recordType, objectId);
    const val = this.buf.readInt32LE(this.offset);
    this.offset += 4;
    return val;
  }

  private read7BitEncodedInt(recordType?: number, objectId?: number): number {
    let result = 0;
    let shift = 0;
    for (let i = 0; i < 5; i += 1) {
      this.ensureAvailable(1, '7-bit string length', recordType, objectId);
      const b = this.buf[this.offset];
      this.offset += 1;
      if (i === 4 && b > 0x07) {
        throw this.parseError(
          `Invalid 7-bit encoded string length: 5th byte ${hexByte(b)} exceeds 0x07`,
          recordType,
          objectId
        );
      }
      result |= (b & 0x7f) << shift;
      if ((b & 0x80) === 0) {
        if (result < 0) {
          throw this.parseError(
            `Invalid negative 7-bit encoded string length ${result}`,
            recordType,
            objectId
          );
        }
        return result;
      }
      shift += 7;
    }
    throw this.parseError('Invalid 7-bit encoded string length: exceeds 5 bytes', recordType, objectId);
  }

  private readLengthPrefixedString(
    recordType?: number,
    objectId?: number
  ): { value: string; rawBytes: Buffer } {
    const byteLen = this.read7BitEncodedInt(recordType, objectId);
    if (byteLen > MAX_STRING_BYTES) {
      throw this.parseError(
        `String byte length ${byteLen} exceeds MAX_STRING_BYTES (${MAX_STRING_BYTES})`,
        recordType,
        objectId
      );
    }
    this.ensureAvailable(byteLen, 'length-prefixed string payload', recordType, objectId);
    const rawBytes = Buffer.from(this.buf.subarray(this.offset, this.offset + byteLen));
    const value = rawBytes.toString('utf8');
    this.offset += byteLen;
    return { value, rawBytes };
  }

  private chargeArrayElements(
    count: number,
    recordType: number,
    objectId: number
  ): void {
    if (!Number.isSafeInteger(count) || count < 0 || count > MAX_TOTAL_ARRAY_ELEMENTS - this.totalArrayElements) {
      throw this.parseError(
        `Cumulative array element count exceeds MAX_TOTAL_ARRAY_ELEMENTS (${MAX_TOTAL_ARRAY_ELEMENTS})`,
        recordType,
        objectId
      );
    }
    this.totalArrayElements += count;
  }

  private validatePrimitiveArrayFloor(
    elementCount: number,
    primitiveType: number,
    recordType: number,
    objectId: number
  ): void {
    const minBytesPerElement = getInlinePrimitiveMinBytes(
      primitiveType,
      this.offset,
      recordType,
      objectId
    );
    const remainingBytes = Math.max(0, this.buf.length - this.offset);
    if (elementCount > Math.floor(remainingBytes / minBytesPerElement)) {
      const minBytesNeeded = elementCount * minBytesPerElement;
      throw new SaveCodecError(
        `Truncated primitive array (recordType ${hexByte(recordType)}, objectId ${objectId}, offset ${this.offset}): elementCount ${elementCount} requires minBytesNeeded ${minBytesNeeded}, but remainingBytes is ${remainingBytes}`,
        'PARSE_FAILED'
      );
    }
  }

  private registerObjectId(
    objectId: number,
    record: ObjectRecordAst,
    recordType: number
  ): void {
    if (this.objectsById.has(objectId)) {
      throw this.parseError(`Duplicate objectId ${objectId}`, recordType, objectId);
    }
    this.objectsById.set(objectId, record);
    if (objectId > this.maxObjectId) {
      this.maxObjectId = objectId;
    }
  }

  private bumpRecordCount(recordType?: number, objectId?: number): void {
    this.recordCount += 1;
    if (this.recordCount > MAX_RECORDS) {
      throw this.parseError(
        `Record count exceeds MAX_RECORDS (${MAX_RECORDS})`,
        recordType,
        objectId
      );
    }
  }

  private readPrimitive(
    primitiveType: number,
    recordType: number,
    objectId?: number
  ): PrimitiveValueAst {
    getInlinePrimitiveMinBytes(primitiveType, this.offset, recordType, objectId);

    switch (primitiveType) {
      case PrimitiveType.Boolean: {
        this.ensureAvailable(1, 'Boolean', recordType, objectId);
        const rawBytes = Buffer.from(this.buf.subarray(this.offset, this.offset + 1));
        this.offset += 1;
        return { primitiveType, value: rawBytes[0] !== 0, rawBytes };
      }
      case PrimitiveType.Byte: {
        this.ensureAvailable(1, 'Byte', recordType, objectId);
        const rawBytes = Buffer.from(this.buf.subarray(this.offset, this.offset + 1));
        this.offset += 1;
        return { primitiveType, value: rawBytes.readUInt8(0), rawBytes };
      }
      case PrimitiveType.SByte: {
        this.ensureAvailable(1, 'SByte', recordType, objectId);
        const rawBytes = Buffer.from(this.buf.subarray(this.offset, this.offset + 1));
        this.offset += 1;
        return { primitiveType, value: rawBytes.readInt8(0), rawBytes };
      }
      case PrimitiveType.Char: {
        this.ensureAvailable(1, 'Char lead byte', recordType, objectId);
        const charLen = getUtf8CharByteLength(this.buf[this.offset]);
        if (charLen < 0) {
          throw this.parseError(
            `Invalid UTF-8 lead byte ${hexByte(this.buf[this.offset])} for Char`,
            recordType,
            objectId
          );
        }
        this.ensureAvailable(charLen, 'Char', recordType, objectId);
        const rawBytes = Buffer.from(this.buf.subarray(this.offset, this.offset + charLen));
        this.offset += charLen;
        return { primitiveType, value: rawBytes.toString('utf8'), rawBytes };
      }
      case PrimitiveType.Decimal: {
        const str = this.readLengthPrefixedString(recordType, objectId);
        return { primitiveType, value: str.value, rawBytes: str.rawBytes };
      }
      case PrimitiveType.Int16: {
        this.ensureAvailable(2, 'Int16', recordType, objectId);
        const rawBytes = Buffer.from(this.buf.subarray(this.offset, this.offset + 2));
        this.offset += 2;
        return { primitiveType, value: rawBytes.readInt16LE(0), rawBytes };
      }
      case PrimitiveType.UInt16: {
        this.ensureAvailable(2, 'UInt16', recordType, objectId);
        const rawBytes = Buffer.from(this.buf.subarray(this.offset, this.offset + 2));
        this.offset += 2;
        return { primitiveType, value: rawBytes.readUInt16LE(0), rawBytes };
      }
      case PrimitiveType.Int32: {
        this.ensureAvailable(4, 'Int32', recordType, objectId);
        const rawBytes = Buffer.from(this.buf.subarray(this.offset, this.offset + 4));
        this.offset += 4;
        return { primitiveType, value: rawBytes.readInt32LE(0), rawBytes };
      }
      case PrimitiveType.UInt32: {
        this.ensureAvailable(4, 'UInt32', recordType, objectId);
        const rawBytes = Buffer.from(this.buf.subarray(this.offset, this.offset + 4));
        this.offset += 4;
        return { primitiveType, value: rawBytes.readUInt32LE(0), rawBytes };
      }
      case PrimitiveType.Single: {
        this.ensureAvailable(4, 'Single', recordType, objectId);
        const rawBytes = Buffer.from(this.buf.subarray(this.offset, this.offset + 4));
        this.offset += 4;
        return { primitiveType, value: rawBytes.readFloatLE(0), rawBytes };
      }
      case PrimitiveType.Double: {
        this.ensureAvailable(8, 'Double', recordType, objectId);
        const rawBytes = Buffer.from(this.buf.subarray(this.offset, this.offset + 8));
        this.offset += 8;
        return { primitiveType, value: rawBytes.readDoubleLE(0), rawBytes };
      }
      case PrimitiveType.Int64:
      case PrimitiveType.TimeSpan:
      case PrimitiveType.DateTime: {
        this.ensureAvailable(8, `Int64/DateTime/TimeSpan(${primitiveType})`, recordType, objectId);
        const rawBytes = Buffer.from(this.buf.subarray(this.offset, this.offset + 8));
        this.offset += 8;
        return { primitiveType, value: rawBytes.readBigInt64LE(0), rawBytes };
      }
      case PrimitiveType.UInt64: {
        this.ensureAvailable(8, 'UInt64', recordType, objectId);
        const rawBytes = Buffer.from(this.buf.subarray(this.offset, this.offset + 8));
        this.offset += 8;
        return { primitiveType, value: rawBytes.readBigUInt64LE(0), rawBytes };
      }
      default:
        throw this.parseError(
          `Unsupported PrimitiveTypeEnum ${primitiveType}`,
          recordType,
          objectId
        );
    }
  }

  private readAdditionalTypeInfo(
    binaryType: number,
    recordType: number,
    objectId: number
  ): AdditionalTypeInfo {
    switch (binaryType) {
      case BinaryType.Primitive: {
        const primitiveType = this.readUInt8('AdditionalInfo PrimitiveTypeEnum', recordType, objectId);
        return { kind: 'primitive', primitiveType };
      }
      case BinaryType.PrimitiveArray: {
        const primitiveType = this.readUInt8('AdditionalInfo PrimitiveArray type', recordType, objectId);
        return { kind: 'primitiveArray', primitiveType };
      }
      case BinaryType.SystemClass: {
        const className = this.readLengthPrefixedString(recordType, objectId).value;
        return { kind: 'systemClass', className };
      }
      case BinaryType.Class: {
        const typeName = this.readLengthPrefixedString(recordType, objectId).value;
        const libraryId = this.readInt32LE('ClassTypeInfo libraryId', recordType, objectId);
        return { kind: 'class', typeName, libraryId };
      }
      case BinaryType.String:
      case BinaryType.Object:
      case BinaryType.ObjectArray:
      case BinaryType.StringArray:
        return { kind: 'none' };
      default:
        throw this.parseError(
          `Unknown BinaryTypeEnum ${binaryType}`,
          recordType,
          objectId
        );
    }
  }

  private readClassInfo(
    recordType: number
  ): { objectId: number; className: string; memberNames: string[] } {
    const objectId = this.readInt32LE('ClassInfo objectId', recordType);
    const className = this.readLengthPrefixedString(recordType, objectId).value;
    const memberCount = this.readInt32LE('ClassInfo memberCount', recordType, objectId);
    if (memberCount < 0 || memberCount > MAX_ARRAY_LENGTH) {
      throw this.parseError(
        `Invalid class memberCount ${memberCount}`,
        recordType,
        objectId
      );
    }
    const memberNames: string[] = [];
    for (let i = 0; i < memberCount; i += 1) {
      memberNames.push(this.readLengthPrefixedString(recordType, objectId).value);
    }
    return { objectId, className, memberNames };
  }

  private readMemberTypeInfo(
    memberCount: number,
    recordType: number,
    objectId: number
  ): MemberTypeInfo {
    this.ensureAvailable(memberCount, 'MemberTypeInfo binaryTypes', recordType, objectId);
    const binaryTypes: number[] = new Array<number>(memberCount);
    for (let i = 0; i < memberCount; i += 1) {
      binaryTypes[i] = this.buf.readUInt8(this.offset);
      this.offset += 1;
    }
    const additionalInfos: AdditionalTypeInfo[] = new Array<AdditionalTypeInfo>(memberCount);
    for (let i = 0; i < memberCount; i += 1) {
      additionalInfos[i] = this.readAdditionalTypeInfo(binaryTypes[i], recordType, objectId);
    }
    return { binaryTypes, additionalInfos };
  }

  private readClassMembers(
    memberCount: number,
    memberTypeInfo: MemberTypeInfo | undefined,
    recordType: number,
    objectId: number,
    depth: number
  ): MemberSlotAst[] {
    const members: MemberSlotAst[] = [];
    for (let i = 0; i < memberCount; i += 1) {
      if (memberTypeInfo && memberTypeInfo.binaryTypes[i] === BinaryType.Primitive) {
        const info = memberTypeInfo.additionalInfos[i];
        const primitiveType = info.kind === 'primitive' ? info.primitiveType : -1;
        members.push({
          kind: 'primitive',
          data: this.readPrimitive(primitiveType, recordType, objectId),
        });
      } else {
        const rec = this.readValueRecord(depth + 1, null, recordType, objectId);
        members.push({ kind: 'record', record: rec });
      }
    }
    return members;
  }

  private readBinaryLibrary(): BinaryLibraryRecord {
    const libraryId = this.readInt32LE('BinaryLibrary libraryId', RecordType.BinaryLibrary);
    const libraryName = this.readLengthPrefixedString(RecordType.BinaryLibrary, libraryId).value;
    return {
      recordType: RecordType.BinaryLibrary,
      libraryId,
      libraryName,
    };
  }

  private readRecordElementsWithSlotBudget(
    totalSlots: number,
    depth: number,
    recordType: number,
    objectId: number
  ): ValueRecordAst[] {
    const elements: ValueRecordAst[] = [];
    let remainingSlots = totalSlots;
    while (remainingSlots > 0) {
      const elem = this.readValueRecord(depth + 1, remainingSlots, recordType, objectId);
      elements.push(elem);
      if (
        elem.recordType === RecordType.ObjectNullMultiple256 ||
        elem.recordType === RecordType.ObjectNullMultiple
      ) {
        remainingSlots -= elem.nullCount;
      } else {
        remainingSlots -= 1;
      }
    }
    return elements;
  }

  private readValueRecord(
    depth: number,
    remainingSlots: number | null,
    parentRecordType?: number,
    parentObjectId?: number
  ): ValueRecordAst {
    if (depth > MAX_DEPTH) {
      throw this.parseError(
        `NRBF nesting depth exceeds MAX_DEPTH (${MAX_DEPTH})`,
        parentRecordType,
        parentObjectId
      );
    }

    const leadingLibraries: BinaryLibraryRecord[] = [];
    while (true) {
      const recordTypeOffset = this.offset;
      if (this.offset >= this.buf.length) {
        throw new SaveCodecError(
          `Unexpected EOF waiting for NRBF record (offset ${recordTypeOffset})`,
          'PARSE_FAILED'
        );
      }
      const recordType = this.buf.readUInt8(this.offset);
      this.offset += 1;
      this.bumpRecordCount(recordType);

      if (recordType === RecordType.BinaryLibrary) {
        leadingLibraries.push(this.readBinaryLibrary());
        continue;
      }

      switch (recordType) {
        case RecordType.ClassWithId: {
          const objectId = this.readInt32LE('ClassWithId objectId', recordType);
          const metadataId = this.readInt32LE('ClassWithId metadataId', recordType, objectId);
          const meta = this.classMetaById.get(metadataId);
          if (!meta) {
            throw this.parseError(
              `Missing ClassWithId metadata reference for metadataId ${metadataId}`,
              recordType,
              objectId
            );
          }
          const rec: ClassRecordAst = {
            recordType,
            leadingLibraries,
            objectId,
            metadataId,
            className: meta.className,
            memberNames: meta.memberNames,
            memberTypeInfo: meta.memberTypeInfo,
            members: [],
          };
          this.registerObjectId(objectId, rec, recordType);
          rec.members = this.readClassMembers(
            meta.memberNames.length,
            meta.memberTypeInfo,
            recordType,
            objectId,
            depth
          );
          return rec;
        }

        case RecordType.SystemClassWithMembers: {
          const info = this.readClassInfo(recordType);
          const rec: ClassRecordAst = {
            recordType,
            leadingLibraries,
            objectId: info.objectId,
            className: info.className,
            memberNames: info.memberNames,
            members: [],
          };
          if (this.classMetaById.has(info.objectId)) {
            throw this.parseError(`Duplicate class metadata objectId ${info.objectId}`, recordType, info.objectId);
          }
          this.classMetaById.set(info.objectId, rec);
          this.registerObjectId(info.objectId, rec, recordType);
          rec.members = this.readClassMembers(info.memberNames.length, undefined, recordType, info.objectId, depth);
          return rec;
        }

        case RecordType.ClassWithMembers: {
          const info = this.readClassInfo(recordType);
          const libraryId = this.readInt32LE('ClassWithMembers libraryId', recordType, info.objectId);
          const rec: ClassRecordAst = {
            recordType,
            leadingLibraries,
            objectId: info.objectId,
            className: info.className,
            memberNames: info.memberNames,
            libraryId,
            members: [],
          };
          if (this.classMetaById.has(info.objectId)) {
            throw this.parseError(`Duplicate class metadata objectId ${info.objectId}`, recordType, info.objectId);
          }
          this.classMetaById.set(info.objectId, rec);
          this.registerObjectId(info.objectId, rec, recordType);
          rec.members = this.readClassMembers(info.memberNames.length, undefined, recordType, info.objectId, depth);
          return rec;
        }

        case RecordType.SystemClassWithMembersAndTypes: {
          const info = this.readClassInfo(recordType);
          const memberTypeInfo = this.readMemberTypeInfo(info.memberNames.length, recordType, info.objectId);
          const rec: ClassRecordAst = {
            recordType,
            leadingLibraries,
            objectId: info.objectId,
            className: info.className,
            memberNames: info.memberNames,
            memberTypeInfo,
            members: [],
          };
          if (this.classMetaById.has(info.objectId)) {
            throw this.parseError(`Duplicate class metadata objectId ${info.objectId}`, recordType, info.objectId);
          }
          this.classMetaById.set(info.objectId, rec);
          this.registerObjectId(info.objectId, rec, recordType);
          rec.members = this.readClassMembers(info.memberNames.length, memberTypeInfo, recordType, info.objectId, depth);
          return rec;
        }

        case RecordType.ClassWithMembersAndTypes: {
          const info = this.readClassInfo(recordType);
          const memberTypeInfo = this.readMemberTypeInfo(info.memberNames.length, recordType, info.objectId);
          const libraryId = this.readInt32LE('ClassWithMembersAndTypes libraryId', recordType, info.objectId);
          const rec: ClassRecordAst = {
            recordType,
            leadingLibraries,
            objectId: info.objectId,
            className: info.className,
            memberNames: info.memberNames,
            memberTypeInfo,
            libraryId,
            members: [],
          };
          if (this.classMetaById.has(info.objectId)) {
            throw this.parseError(`Duplicate class metadata objectId ${info.objectId}`, recordType, info.objectId);
          }
          this.classMetaById.set(info.objectId, rec);
          this.registerObjectId(info.objectId, rec, recordType);
          rec.members = this.readClassMembers(info.memberNames.length, memberTypeInfo, recordType, info.objectId, depth);
          return rec;
        }

        case RecordType.BinaryObjectString: {
          const objectId = this.readInt32LE('BinaryObjectString objectId', recordType);
          const str = this.readLengthPrefixedString(recordType, objectId);
          const rec: BinaryObjectStringAst = {
            recordType,
            leadingLibraries,
            objectId,
            value: str.value,
            rawStringBytes: str.rawBytes,
          };
          this.registerObjectId(objectId, rec, recordType);
          return rec;
        }

        case RecordType.BinaryArray: {
          const objectId = this.readInt32LE('BinaryArray objectId', recordType);
          const binaryArrayType = this.readUInt8('BinaryArrayTypeEnum', recordType, objectId);
          if (binaryArrayType > BinaryArrayType.RectangularOffset) {
            throw this.parseError(
              `Unknown BinaryArrayTypeEnum ${binaryArrayType}`,
              recordType,
              objectId
            );
          }
          const rank = this.readInt32LE('BinaryArray rank', recordType, objectId);
          if (rank <= 0 || rank > MAX_DEPTH) {
            throw this.parseError(
              `Invalid BinaryArray rank ${rank} (allowed 1..${MAX_DEPTH})`,
              recordType,
              objectId
            );
          }
          this.ensureAvailable(rank * 4, 'BinaryArray lengths', recordType, objectId);
          const lengths: number[] = new Array<number>(rank);
          let totalElements = 1;
          for (let i = 0; i < rank; i += 1) {
            const dimLen = this.readInt32LE(`BinaryArray length[${i}]`, recordType, objectId);
            if (dimLen < 0 || dimLen > MAX_ARRAY_LENGTH) {
              throw this.parseError(
                `Invalid BinaryArray dimension length ${dimLen} at axis ${i}`,
                recordType,
                objectId
              );
            }
            lengths[i] = dimLen;
            totalElements *= dimLen;
            if (!Number.isSafeInteger(totalElements) || totalElements > MAX_ARRAY_LENGTH) {
              throw this.parseError(
                `BinaryArray total element product overflows or exceeds MAX_ARRAY_LENGTH (${MAX_ARRAY_LENGTH})`,
                recordType,
                objectId
              );
            }
          }

          let lowerBounds: number[] | undefined;
          if (
            binaryArrayType === BinaryArrayType.SingleOffset ||
            binaryArrayType === BinaryArrayType.JaggedOffset ||
            binaryArrayType === BinaryArrayType.RectangularOffset
          ) {
            this.ensureAvailable(rank * 4, 'BinaryArray lowerBounds', recordType, objectId);
            lowerBounds = new Array<number>(rank);
            for (let i = 0; i < rank; i += 1) {
              lowerBounds[i] = this.readInt32LE(`BinaryArray lowerBound[${i}]`, recordType, objectId);
            }
          }

          const typeEnum = this.readUInt8('BinaryArray BinaryTypeEnum', recordType, objectId);
          const additionalInfo = this.readAdditionalTypeInfo(typeEnum, recordType, objectId);

          this.chargeArrayElements(totalElements, recordType, objectId);

          const rec: BinaryArrayAst = {
            recordType,
            leadingLibraries,
            objectId,
            binaryArrayType,
            rank,
            lengths,
            lowerBounds,
            typeEnum,
            additionalInfo,
            totalElements,
          };
          this.registerObjectId(objectId, rec, recordType);

          if (typeEnum === BinaryType.Primitive) {
            const primitiveType =
              additionalInfo.kind === 'primitive' ? additionalInfo.primitiveType : -1;
            this.validatePrimitiveArrayFloor(totalElements, primitiveType, recordType, objectId);
            const primitiveElements: PrimitiveValueAst[] = new Array<PrimitiveValueAst>(totalElements);
            for (let i = 0; i < totalElements; i += 1) {
              primitiveElements[i] = this.readPrimitive(primitiveType, recordType, objectId);
            }
            rec.primitiveElements = primitiveElements;
          } else {
            rec.recordElements = this.readRecordElementsWithSlotBudget(
              totalElements,
              depth,
              recordType,
              objectId
            );
          }

          return rec;
        }

        case RecordType.MemberPrimitiveTyped: {
          const primitiveType = this.readUInt8('MemberPrimitiveTyped PrimitiveTypeEnum', recordType);
          const data = this.readPrimitive(primitiveType, recordType);
          return {
            recordType,
            leadingLibraries,
            data,
          };
        }

        case RecordType.MemberReference: {
          const idRef = this.readInt32LE('MemberReference idRef', recordType);
          return {
            recordType,
            leadingLibraries,
            idRef,
          };
        }

        case RecordType.ObjectNull:
          return { recordType, leadingLibraries };

        case RecordType.ObjectNullMultiple256: {
          if (remainingSlots === null) {
            throw this.parseError(
              'ObjectNullMultiple256 is invalid outside an array slot budget context',
              recordType
            );
          }
          const nullCount = this.readUInt8('ObjectNullMultiple256 nullCount', recordType);
          if (nullCount <= 0 || nullCount > MAX_ARRAY_LENGTH || nullCount > remainingSlots) {
            throw this.parseError(
              `Invalid ObjectNullMultiple256 nullCount ${nullCount} (remainingSlots ${remainingSlots})`,
              recordType
            );
          }
          return { recordType, leadingLibraries, nullCount };
        }

        case RecordType.ObjectNullMultiple: {
          if (remainingSlots === null) {
            throw this.parseError(
              'ObjectNullMultiple is invalid outside an array slot budget context',
              recordType
            );
          }
          const nullCount = this.readInt32LE('ObjectNullMultiple nullCount', recordType);
          if (nullCount <= 0 || nullCount > MAX_ARRAY_LENGTH || nullCount > remainingSlots) {
            throw this.parseError(
              `Invalid ObjectNullMultiple nullCount ${nullCount} (remainingSlots ${remainingSlots})`,
              recordType
            );
          }
          return { recordType, leadingLibraries, nullCount };
        }

        case RecordType.ArraySinglePrimitive: {
          const objectId = this.readInt32LE('ArraySinglePrimitive objectId', recordType);
          const length = this.readInt32LE('ArraySinglePrimitive length', recordType, objectId);
          if (length < 0 || length > MAX_ARRAY_LENGTH) {
            throw this.parseError(
              `Invalid ArraySinglePrimitive length ${length}`,
              recordType,
              objectId
            );
          }
          const primitiveType = this.readUInt8('ArraySinglePrimitive PrimitiveTypeEnum', recordType, objectId);
          this.chargeArrayElements(length, recordType, objectId);
          this.validatePrimitiveArrayFloor(length, primitiveType, recordType, objectId);
          const elements: PrimitiveValueAst[] = new Array<PrimitiveValueAst>(length);
          for (let i = 0; i < length; i += 1) {
            elements[i] = this.readPrimitive(primitiveType, recordType, objectId);
          }
          const rec: ArraySinglePrimitiveAst = {
            recordType,
            leadingLibraries,
            objectId,
            length,
            primitiveType,
            elements,
          };
          this.registerObjectId(objectId, rec, recordType);
          return rec;
        }

        case RecordType.ArraySingleObject: {
          const objectId = this.readInt32LE('ArraySingleObject objectId', recordType);
          const length = this.readInt32LE('ArraySingleObject length', recordType, objectId);
          if (length < 0 || length > MAX_ARRAY_LENGTH) {
            throw this.parseError(
              `Invalid ArraySingleObject length ${length}`,
              recordType,
              objectId
            );
          }
          this.chargeArrayElements(length, recordType, objectId);
          const rec: ArraySingleObjectAst = {
            recordType,
            leadingLibraries,
            objectId,
            length,
            elements: [],
          };
          this.registerObjectId(objectId, rec, recordType);
          rec.elements = this.readRecordElementsWithSlotBudget(length, depth, recordType, objectId);
          return rec;
        }

        case RecordType.ArraySingleString: {
          const objectId = this.readInt32LE('ArraySingleString objectId', recordType);
          const length = this.readInt32LE('ArraySingleString length', recordType, objectId);
          if (length < 0 || length > MAX_ARRAY_LENGTH) {
            throw this.parseError(
              `Invalid ArraySingleString length ${length}`,
              recordType,
              objectId
            );
          }
          this.chargeArrayElements(length, recordType, objectId);
          const rec: ArraySingleStringAst = {
            recordType,
            leadingLibraries,
            objectId,
            length,
            elements: [],
          };
          this.registerObjectId(objectId, rec, recordType);
          rec.elements = this.readRecordElementsWithSlotBudget(length, depth, recordType, objectId);
          return rec;
        }

        case RecordType.MessageEnd:
          throw this.parseError('Unexpected MessageEnd while reading nested record value', recordType);

        default:
          throw new SaveCodecError(
            `Unknown or unsupported MS-NRBF record type ${hexByte(recordType)} at offset ${recordTypeOffset}`,
            'PARSE_FAILED'
          );
      }
    }
  }

  parse(): NrbfStreamAst {
    if (this.buf.length === 0) {
      throw this.parseError('Empty MS-NRBF buffer');
    }

    const firstType = this.buf.readUInt8(this.offset);
    this.offset += 1;
    this.bumpRecordCount(firstType);

    if (firstType !== RecordType.SerializedStreamHeader) {
      throw new SaveCodecError(
        `Invalid MS-NRBF stream: expected SerializedStreamHeader (0x00), got ${hexByte(firstType)} at offset 0`,
        'PARSE_FAILED'
      );
    }

    const header: StreamHeaderRecord = {
      recordType: RecordType.SerializedStreamHeader,
      rootId: this.readInt32LE('SerializedStreamHeader rootId', firstType),
      headerId: this.readInt32LE('SerializedStreamHeader headerId', firstType),
      majorVersion: this.readInt32LE('SerializedStreamHeader majorVersion', firstType),
      minorVersion: this.readInt32LE('SerializedStreamHeader minorVersion', firstType),
    };

    const records: TopLevelRecordAst[] = [];
    const trailingLibraries: BinaryLibraryRecord[] = [];
    let pendingLibraries: BinaryLibraryRecord[] = [];
    let sawMessageEnd = false;

    while (this.offset < this.buf.length) {
      const recordTypeOffset = this.offset;
      const recordType = this.buf.readUInt8(this.offset);
      if (recordType === RecordType.MessageEnd) {
        this.offset += 1;
        this.bumpRecordCount(recordType);
        trailingLibraries.push(...pendingLibraries);
        pendingLibraries = [];
        sawMessageEnd = true;
        break;
      }
      if (recordType === RecordType.BinaryLibrary) {
        this.offset += 1;
        this.bumpRecordCount(recordType);
        const lib = this.readBinaryLibrary();
        pendingLibraries.push(lib);
        continue;
      }

      // Put offset back so readValueRecord reads the recordType byte cleanly
      this.offset = recordTypeOffset;
      const rec = this.readValueRecord(0, null);
      if (pendingLibraries.length > 0) {
        rec.leadingLibraries.unshift(...pendingLibraries);
        pendingLibraries = [];
      }
      records.push(rec);
    }

    if (!sawMessageEnd) {
      throw this.parseError('Missing MS-NRBF MessageEnd (0x0b) terminator before EOF');
    }

    return {
      header,
      records,
      trailingLibraries,
      objectsById: this.objectsById,
      classMetaById: this.classMetaById,
      maxObjectId: this.maxObjectId,
    };
  }
}

class NrbfWriter {
  private chunks: Buffer[] = [];

  private writeUInt8(val: number): void {
    const b = Buffer.alloc(1);
    b.writeUInt8(val & 0xff, 0);
    this.chunks.push(b);
  }

  private writeInt32LE(val: number): void {
    const b = Buffer.alloc(4);
    b.writeInt32LE(val | 0, 0);
    this.chunks.push(b);
  }

  private write7BitEncodedInt(val: number): void {
    if (!Number.isInteger(val) || val < 0 || val > 0x7fffffff) {
      throw new SaveCodecError(`Invalid 7-bit string length for write: ${val}`, 'PARSE_FAILED');
    }
    const bytes: number[] = [];
    let n = val >>> 0;
    while (n >= 0x80) {
      bytes.push((n & 0x7f) | 0x80);
      n >>>= 7;
    }
    bytes.push(n & 0x7f);
    this.chunks.push(Buffer.from(bytes));
  }

  private writeLengthPrefixedString(value: string, rawBytes: Buffer | null): void {
    const payload = rawBytes ?? Buffer.from(value, 'utf8');
    if (payload.length > MAX_STRING_BYTES) {
      throw new SaveCodecError(
        `String byte length ${payload.length} exceeds MAX_STRING_BYTES (${MAX_STRING_BYTES})`,
        'PARSE_FAILED'
      );
    }
    this.write7BitEncodedInt(payload.length);
    this.chunks.push(payload);
  }

  private writeBinaryLibrary(lib: BinaryLibraryRecord): void {
    this.writeUInt8(RecordType.BinaryLibrary);
    this.writeInt32LE(lib.libraryId);
    this.writeLengthPrefixedString(lib.libraryName, null);
  }

  private writeLeadingLibraries(libs: BinaryLibraryRecord[]): void {
    for (const lib of libs) {
      this.writeBinaryLibrary(lib);
    }
  }

  private writeAdditionalTypeInfo(info: AdditionalTypeInfo): void {
    switch (info.kind) {
      case 'none':
        return;
      case 'primitive':
      case 'primitiveArray':
        this.writeUInt8(info.primitiveType);
        return;
      case 'systemClass':
        this.writeLengthPrefixedString(info.className, null);
        return;
      case 'class':
        this.writeLengthPrefixedString(info.typeName, null);
        this.writeInt32LE(info.libraryId);
        return;
    }
  }

  private writeMemberTypeInfo(info: MemberTypeInfo): void {
    const b = Buffer.alloc(info.binaryTypes.length);
    for (let i = 0; i < info.binaryTypes.length; i += 1) {
      b.writeUInt8(info.binaryTypes[i] & 0xff, i);
    }
    this.chunks.push(b);
    for (const add of info.additionalInfos) {
      this.writeAdditionalTypeInfo(add);
    }
  }

  private writeClassInfo(objectId: number, className: string, memberNames: string[]): void {
    this.writeInt32LE(objectId);
    this.writeLengthPrefixedString(className, null);
    this.writeInt32LE(memberNames.length);
    for (const name of memberNames) {
      this.writeLengthPrefixedString(name, null);
    }
  }

  private writePrimitive(data: PrimitiveValueAst): void {
    if (data.primitiveType === PrimitiveType.Decimal) {
      this.writeLengthPrefixedString(String(data.value), data.rawBytes);
      return;
    }

    if (data.rawBytes) {
      this.chunks.push(data.rawBytes);
      return;
    }

    switch (data.primitiveType) {
      case PrimitiveType.Boolean: {
        const b = Buffer.alloc(1);
        b[0] = data.value ? 1 : 0;
        this.chunks.push(b);
        return;
      }
      case PrimitiveType.Byte: {
        const b = Buffer.alloc(1);
        b.writeUInt8(Math.max(0, Math.min(255, Math.trunc(Number(data.value)))) & 0xff, 0);
        this.chunks.push(b);
        return;
      }
      case PrimitiveType.SByte: {
        const b = Buffer.alloc(1);
        b.writeInt8(Math.max(-128, Math.min(127, Math.trunc(Number(data.value)))), 0);
        this.chunks.push(b);
        return;
      }
      case PrimitiveType.Char: {
        const str = String(data.value);
        const charBuf = Buffer.from(str.length > 0 ? str[0] : '\0', 'utf8');
        this.chunks.push(charBuf);
        return;
      }
      case PrimitiveType.Int16: {
        const b = Buffer.alloc(2);
        b.writeInt16LE(Math.max(-32768, Math.min(32767, Math.trunc(Number(data.value)))), 0);
        this.chunks.push(b);
        return;
      }
      case PrimitiveType.UInt16: {
        const b = Buffer.alloc(2);
        b.writeUInt16LE(Math.max(0, Math.min(65535, Math.trunc(Number(data.value)))), 0);
        this.chunks.push(b);
        return;
      }
      case PrimitiveType.Int32: {
        const b = Buffer.alloc(4);
        b.writeInt32LE(Math.trunc(Number(data.value)) | 0, 0);
        this.chunks.push(b);
        return;
      }
      case PrimitiveType.UInt32: {
        const b = Buffer.alloc(4);
        b.writeUInt32LE(Math.trunc(Number(data.value)) >>> 0, 0);
        this.chunks.push(b);
        return;
      }
      case PrimitiveType.Single: {
        const b = Buffer.alloc(4);
        b.writeFloatLE(Number(data.value), 0);
        this.chunks.push(b);
        return;
      }
      case PrimitiveType.Double: {
        const b = Buffer.alloc(8);
        b.writeDoubleLE(Number(data.value), 0);
        this.chunks.push(b);
        return;
      }
      case PrimitiveType.Int64:
      case PrimitiveType.TimeSpan:
      case PrimitiveType.DateTime: {
        const b = Buffer.alloc(8);
        const big =
          typeof data.value === 'bigint'
            ? data.value
            : typeof data.value === 'string' && isInt64String(data.value)
              ? BigInt(data.value)
              : BigInt(Math.trunc(Number(data.value)));
        b.writeBigInt64LE(big, 0);
        this.chunks.push(b);
        return;
      }
      case PrimitiveType.UInt64: {
        const b = Buffer.alloc(8);
        const big =
          typeof data.value === 'bigint'
            ? data.value
            : typeof data.value === 'string' && isUInt64String(data.value)
              ? BigInt(data.value)
              : BigInt(Math.max(0, Math.trunc(Number(data.value))));
        b.writeBigUInt64LE(big, 0);
        this.chunks.push(b);
        return;
      }
      default:
        throw new SaveCodecError(`Unsupported PrimitiveTypeEnum ${data.primitiveType} during encode`, 'PARSE_FAILED');
    }
  }

  private writeRecord(rec: TopLevelRecordAst): void {
    if (rec.recordType === RecordType.BinaryLibrary) {
      this.writeBinaryLibrary(rec);
      return;
    }

    this.writeLeadingLibraries(rec.leadingLibraries);

    switch (rec.recordType) {
      case RecordType.ClassWithId:
        this.writeUInt8(rec.recordType);
        this.writeInt32LE(rec.objectId);
        this.writeInt32LE(rec.metadataId!);
        for (const m of rec.members) {
          if (m.kind === 'primitive') this.writePrimitive(m.data);
          else this.writeRecord(m.record);
        }
        return;

      case RecordType.SystemClassWithMembers:
        this.writeUInt8(rec.recordType);
        this.writeClassInfo(rec.objectId, rec.className, rec.memberNames);
        for (const m of rec.members) {
          if (m.kind === 'primitive') this.writePrimitive(m.data);
          else this.writeRecord(m.record);
        }
        return;

      case RecordType.ClassWithMembers:
        this.writeUInt8(rec.recordType);
        this.writeClassInfo(rec.objectId, rec.className, rec.memberNames);
        this.writeInt32LE(rec.libraryId!);
        for (const m of rec.members) {
          if (m.kind === 'primitive') this.writePrimitive(m.data);
          else this.writeRecord(m.record);
        }
        return;

      case RecordType.SystemClassWithMembersAndTypes:
        this.writeUInt8(rec.recordType);
        this.writeClassInfo(rec.objectId, rec.className, rec.memberNames);
        this.writeMemberTypeInfo(rec.memberTypeInfo!);
        for (const m of rec.members) {
          if (m.kind === 'primitive') this.writePrimitive(m.data);
          else this.writeRecord(m.record);
        }
        return;

      case RecordType.ClassWithMembersAndTypes:
        this.writeUInt8(rec.recordType);
        this.writeClassInfo(rec.objectId, rec.className, rec.memberNames);
        this.writeMemberTypeInfo(rec.memberTypeInfo!);
        this.writeInt32LE(rec.libraryId!);
        for (const m of rec.members) {
          if (m.kind === 'primitive') this.writePrimitive(m.data);
          else this.writeRecord(m.record);
        }
        return;

      case RecordType.BinaryObjectString:
        this.writeUInt8(rec.recordType);
        this.writeInt32LE(rec.objectId);
        this.writeLengthPrefixedString(rec.value, rec.rawStringBytes);
        return;

      case RecordType.BinaryArray:
        this.writeUInt8(rec.recordType);
        this.writeInt32LE(rec.objectId);
        this.writeUInt8(rec.binaryArrayType);
        this.writeInt32LE(rec.rank);
        for (const len of rec.lengths) {
          this.writeInt32LE(len);
        }
        if (rec.lowerBounds) {
          for (const lb of rec.lowerBounds) {
            this.writeInt32LE(lb);
          }
        }
        this.writeUInt8(rec.typeEnum);
        this.writeAdditionalTypeInfo(rec.additionalInfo);
        if (rec.primitiveElements) {
          for (const el of rec.primitiveElements) {
            this.writePrimitive(el);
          }
        } else if (rec.recordElements) {
          for (const el of rec.recordElements) {
            this.writeRecord(el);
          }
        }
        return;

      case RecordType.MemberPrimitiveTyped:
        this.writeUInt8(rec.recordType);
        this.writeUInt8(rec.data.primitiveType);
        this.writePrimitive(rec.data);
        return;

      case RecordType.MemberReference:
        this.writeUInt8(rec.recordType);
        this.writeInt32LE(rec.idRef);
        return;

      case RecordType.ObjectNull:
        this.writeUInt8(rec.recordType);
        return;

      case RecordType.ObjectNullMultiple256:
        this.writeUInt8(rec.recordType);
        this.writeUInt8(rec.nullCount);
        return;

      case RecordType.ObjectNullMultiple:
        this.writeUInt8(rec.recordType);
        this.writeInt32LE(rec.nullCount);
        return;

      case RecordType.ArraySinglePrimitive:
        this.writeUInt8(rec.recordType);
        this.writeInt32LE(rec.objectId);
        this.writeInt32LE(rec.length);
        this.writeUInt8(rec.primitiveType);
        for (const el of rec.elements) {
          this.writePrimitive(el);
        }
        return;

      case RecordType.ArraySingleObject:
      case RecordType.ArraySingleString:
        this.writeUInt8(rec.recordType);
        this.writeInt32LE(rec.objectId);
        this.writeInt32LE(rec.length);
        for (const el of rec.elements) {
          this.writeRecord(el);
        }
        return;
    }
  }

  write(ast: NrbfStreamAst): Buffer {
    this.writeUInt8(RecordType.SerializedStreamHeader);
    this.writeInt32LE(ast.header.rootId);
    this.writeInt32LE(ast.header.headerId);
    this.writeInt32LE(ast.header.majorVersion);
    this.writeInt32LE(ast.header.minorVersion);

    for (const rec of ast.records) {
      this.writeRecord(rec);
    }

    this.writeLeadingLibraries(ast.trailingLibraries);
    this.writeUInt8(RecordType.MessageEnd);
    return Buffer.concat(this.chunks);
  }
}

function projectNrbfAst(
  ast: NrbfStreamAst,
  maxBytes: number | undefined
): unknown {
  if (ast.header.rootId === 0) {
    return null;
  }

  const rootRecord = ast.objectsById.get(ast.header.rootId);
  if (!rootRecord) {
    throw new SaveCodecError(
      `Missing root object for rootId ${ast.header.rootId}`,
      'PARSE_FAILED'
    );
  }

  // Per-decode() traversal state (never module-level)
  const activeStack = new Set<number>();
  const memoCache = new Map<number, { value: unknown; weight: number; byteWeight: number }>();
  let expandedNodes = 0;
  let expandedBytes = 0;

  const chargeExpandedNodes = (delta: number): void => {
    if (!Number.isSafeInteger(delta) || delta < 0 || delta > MAX_EXPANDED_NODES - expandedNodes) {
      throw new SaveCodecError(
        'NRBF object graph expansion exceeds maximum node ceiling',
        'PARSE_FAILED'
      );
    }
    expandedNodes += delta;
  };

  const chargeExpandedBytes = (bytes: number): void => {
    if (
      !Number.isSafeInteger(bytes) ||
      bytes < 0 ||
      bytes > Number.MAX_SAFE_INTEGER - expandedBytes
    ) {
      throw new SaveCodecError('Invalid expanded byte delta', 'PARSE_FAILED');
    }
    if (maxBytes !== undefined && bytes > maxBytes - expandedBytes) {
      throw new SaveCodecError(
        formatSaveTooLargeCodecMessage(expandedBytes + bytes, maxBytes, 'Unity binary save'),
        'DECOMPRESSION_FAILED'
      );
    }
    expandedBytes += bytes;
  };

  const expandRecordElements = (
    elements: ValueRecordAst[],
    depth: number
  ): unknown[] => {
    const out: unknown[] = [];
    for (const el of elements) {
      if (
        el.recordType === RecordType.ObjectNullMultiple256 ||
        el.recordType === RecordType.ObjectNullMultiple
      ) {
        chargeExpandedNodes(el.nullCount);
        for (let i = 0; i < el.nullCount; i += 1) {
          out.push(null);
        }
      } else {
        out.push(projectRecord(el, depth + 1));
      }
    }
    return out;
  };

  const shapeNestedArray = (
    flat: unknown[],
    lengths: number[],
    axis: number,
    cursor: { idx: number }
  ): unknown[] => {
    const dim = lengths[axis];
    if (axis === lengths.length - 1) {
      const slice = flat.slice(cursor.idx, cursor.idx + dim);
      cursor.idx += dim;
      return slice;
    }
    const out: unknown[] = new Array<unknown>(dim);
    for (let i = 0; i < dim; i += 1) {
      out[i] = shapeNestedArray(flat, lengths, axis + 1, cursor);
    }
    return out;
  };

  const projectObjectRecord = (rec: ObjectRecordAst, depth: number): unknown => {
    const id = rec.objectId;
    if (activeStack.has(id)) {
      throw new SaveCodecError(
        `Cyclic MemberReference detected for objectId ${id}`,
        'PARSE_FAILED'
      );
    }
    const cached = memoCache.get(id);
    if (cached !== undefined) {
      chargeExpandedNodes(cached.weight);
      chargeExpandedBytes(cached.byteWeight);
      return cached.value;
    }

    const beforeNodes = expandedNodes;
    const beforeBytes = expandedBytes;
    activeStack.add(id);

    let value: unknown;
    try {
      chargeExpandedNodes(1);

      switch (rec.recordType) {
        case RecordType.BinaryObjectString: {
          chargeExpandedBytes(Buffer.byteLength(rec.value, 'utf8'));
          value = rec.value;
          break;
        }

        case RecordType.ArraySinglePrimitive: {
          chargeExpandedNodes(rec.elements.length);
          const arr: unknown[] = new Array<unknown>(rec.elements.length);
          for (let i = 0; i < rec.elements.length; i += 1) {
            const p = projectPrimitiveValue(rec.elements[i]);
            rec.elements[i].projectedValue = p;
            if (typeof p === 'string') {
              chargeExpandedBytes(Buffer.byteLength(p, 'utf8'));
            }
            arr[i] = p;
          }
          value = arr;
          break;
        }

        case RecordType.ArraySingleObject:
        case RecordType.ArraySingleString: {
          value = expandRecordElements(rec.elements, depth);
          break;
        }

        case RecordType.BinaryArray: {
          let flat: unknown[];
          if (rec.primitiveElements) {
            chargeExpandedNodes(rec.primitiveElements.length);
            flat = new Array<unknown>(rec.primitiveElements.length);
            for (let i = 0; i < rec.primitiveElements.length; i += 1) {
              const p = projectPrimitiveValue(rec.primitiveElements[i]);
              rec.primitiveElements[i].projectedValue = p;
              if (typeof p === 'string') {
                chargeExpandedBytes(Buffer.byteLength(p, 'utf8'));
              }
              flat[i] = p;
            }
          } else {
            flat = expandRecordElements(rec.recordElements ?? [], depth);
          }

          if (rec.rank > 1 && rec.lengths[0] > 0) {
            const cursor = { idx: 0 };
            value = shapeNestedArray(flat, rec.lengths, 0, cursor);
          } else if (rec.rank > 1 && rec.lengths[0] === 0) {
            value = [];
          } else {
            value = flat;
          }
          break;
        }

        default: {
          // Class records (0x01 - 0x05)
          const obj: Record<string, unknown> = {};
          obj.$type = rec.className;
          for (let i = 0; i < rec.memberNames.length; i += 1) {
            const memberName = rec.memberNames[i];
            const slot = rec.members[i];
            if (isDangerousKey(memberName) || memberName === '$type') {
              continue;
            }
            if (slot.kind === 'primitive') {
              chargeExpandedNodes(1);
              const p = projectPrimitiveValue(slot.data);
              slot.data.projectedValue = p;
              if (typeof p === 'string') {
                chargeExpandedBytes(Buffer.byteLength(p, 'utf8'));
              }
              obj[memberName] = p;
            } else {
              obj[memberName] = projectRecord(slot.record, depth + 1);
            }
          }
          value = obj;
          break;
        }
      }
    } finally {
      activeStack.delete(id);
    }

    memoCache.set(id, {
      value,
      weight: expandedNodes - beforeNodes,
      byteWeight: expandedBytes - beforeBytes,
    });
    return value;
  };

  const projectRecord = (rec: ValueRecordAst, depth: number): unknown => {
    if (depth > MAX_DEPTH) {
      throw new SaveCodecError(
        `NRBF object graph projection depth exceeds MAX_DEPTH (${MAX_DEPTH})`,
        'PARSE_FAILED'
      );
    }

    switch (rec.recordType) {
      case RecordType.ObjectNull:
        chargeExpandedNodes(1);
        return null;

      case RecordType.ObjectNullMultiple256:
      case RecordType.ObjectNullMultiple:
        chargeExpandedNodes(rec.nullCount);
        return null;

      case RecordType.MemberPrimitiveTyped: {
        chargeExpandedNodes(1);
        const p = projectPrimitiveValue(rec.data);
        rec.data.projectedValue = p;
        if (typeof p === 'string') {
          chargeExpandedBytes(Buffer.byteLength(p, 'utf8'));
        }
        return p;
      }

      case RecordType.MemberReference: {
        const target = ast.objectsById.get(rec.idRef);
        if (!target) {
          throw new SaveCodecError(
            `Missing MemberReference target for objectId ${rec.idRef}`,
            'PARSE_FAILED'
          );
        }
        return projectObjectRecord(target, depth + 1);
      }

      default:
        return projectObjectRecord(rec, depth);
    }
  };

  return projectObjectRecord(rootRecord, 0);
}

function updatePrimitiveFromJs(data: PrimitiveValueAst, jsVal: unknown): void {
  const originalProjected =
    data.projectedValue !== undefined ? data.projectedValue : projectPrimitiveValue(data);
  if (Object.is(jsVal, originalProjected)) {
    return;
  }

  data.rawBytes = null;
  switch (data.primitiveType) {
    case PrimitiveType.Boolean:
      data.value = Boolean(jsVal);
      break;
    case PrimitiveType.Byte:
    case PrimitiveType.SByte:
    case PrimitiveType.Int16:
    case PrimitiveType.UInt16:
    case PrimitiveType.Int32:
    case PrimitiveType.UInt32:
    case PrimitiveType.Single:
    case PrimitiveType.Double:
      if (typeof jsVal === 'number' && Number.isFinite(jsVal)) {
        data.value = jsVal;
      } else if (typeof jsVal === 'string' && jsVal.trim() !== '' && Number.isFinite(Number(jsVal))) {
        data.value = Number(jsVal);
      } else if (typeof jsVal === 'boolean') {
        data.value = jsVal ? 1 : 0;
      }
      break;
    case PrimitiveType.Int64:
    case PrimitiveType.TimeSpan:
    case PrimitiveType.DateTime:
      if (typeof jsVal === 'bigint') {
        data.value = jsVal;
      } else if (typeof jsVal === 'number' && Number.isFinite(jsVal)) {
        data.value = BigInt(Math.trunc(jsVal));
      } else if (typeof jsVal === 'string' && isInt64String(jsVal)) {
        data.value = BigInt(jsVal);
      }
      break;
    case PrimitiveType.UInt64:
      if (typeof jsVal === 'bigint') {
        data.value = jsVal;
      } else if (typeof jsVal === 'number' && Number.isFinite(jsVal)) {
        data.value = BigInt(Math.max(0, Math.trunc(jsVal)));
      } else if (typeof jsVal === 'string' && isUInt64String(jsVal)) {
        data.value = BigInt(jsVal);
      }
      break;
    case PrimitiveType.Char: {
      const s = String(jsVal ?? '');
      data.value = s.length > 0 ? s[0] : '\0';
      break;
    }
    case PrimitiveType.Decimal:
      data.value = String(jsVal ?? '0');
      break;
  }
}

function countObjectReferences(ast: NrbfStreamAst): Map<number, number> {
  const counts = new Map<number, number>();
  const bump = (id: number) => {
    counts.set(id, (counts.get(id) ?? 0) + 1);
  };

  const visitRecord = (rec: TopLevelRecordAst): void => {
    if (rec.recordType === RecordType.BinaryLibrary) return;
    switch (rec.recordType) {
      case RecordType.MemberReference:
        bump(rec.idRef);
        return;
      case RecordType.ClassWithId:
      case RecordType.SystemClassWithMembers:
      case RecordType.ClassWithMembers:
      case RecordType.SystemClassWithMembersAndTypes:
      case RecordType.ClassWithMembersAndTypes:
        bump(rec.objectId);
        for (const m of rec.members) {
          if (m.kind === 'record') visitRecord(m.record);
        }
        return;
      case RecordType.BinaryObjectString:
      case RecordType.ArraySinglePrimitive:
        bump(rec.objectId);
        return;
      case RecordType.ArraySingleObject:
      case RecordType.ArraySingleString:
        bump(rec.objectId);
        for (const el of rec.elements) visitRecord(el);
        return;
      case RecordType.BinaryArray:
        bump(rec.objectId);
        if (rec.recordElements) {
          for (const el of rec.recordElements) visitRecord(el);
        }
        return;
      default:
        return;
    }
  };

  for (const rec of ast.records) {
    visitRecord(rec);
  }
  return counts;
}

function flattenNestedArray(val: unknown[], depth: number): unknown[] {
  if (depth <= 1) return val;
  const out: unknown[] = [];
  for (const item of val) {
    if (Array.isArray(item)) {
      out.push(...flattenNestedArray(item, depth - 1));
    } else {
      out.push(item);
    }
  }
  return out;
}

function reconcileNrbfAst(ast: NrbfStreamAst, jsonData: unknown): void {
  if (ast.header.rootId === 0) return;
  const rootRecord = ast.objectsById.get(ast.header.rootId);
  if (!rootRecord) return;

  const refCounts = countObjectReferences(ast);
  let nextObjectId = Math.max(ast.maxObjectId + 1, 1);
  const visitedObjects = new Set<number>();

  const allocateStringRecord = (value: string): BinaryObjectStringAst => {
    const objectId = nextObjectId;
    nextObjectId += 1;
    const rec: BinaryObjectStringAst = {
      recordType: RecordType.BinaryObjectString,
      leadingLibraries: [],
      objectId,
      value,
      rawStringBytes: null,
    };
    ast.objectsById.set(objectId, rec);
    return rec;
  };

  const reconcileValueSlot = (
    slotRec: ValueRecordAst,
    jsVal: unknown
  ): ValueRecordAst => {
    if (jsVal === null || jsVal === undefined) {
      if (
        slotRec.recordType === RecordType.ObjectNull ||
        slotRec.recordType === RecordType.ObjectNullMultiple256 ||
        slotRec.recordType === RecordType.ObjectNullMultiple
      ) {
        return slotRec;
      }
      return { recordType: RecordType.ObjectNull, leadingLibraries: [] };
    }

    if (slotRec.recordType === RecordType.MemberReference) {
      const target = ast.objectsById.get(slotRec.idRef);
      if (!target) return slotRec;
      if (target.recordType === RecordType.BinaryObjectString && typeof jsVal === 'string') {
        if (target.value === jsVal) return slotRec;
        if ((refCounts.get(target.objectId) ?? 0) > 1) {
          return allocateStringRecord(jsVal);
        }
        target.value = jsVal;
        target.rawStringBytes = null;
        return slotRec;
      }
      reconcileObjectRecord(target, jsVal);
      return slotRec;
    }

    if (slotRec.recordType === RecordType.MemberPrimitiveTyped) {
      updatePrimitiveFromJs(slotRec.data, jsVal);
      return slotRec;
    }

    if (slotRec.recordType === RecordType.BinaryObjectString && typeof jsVal === 'string') {
      if (slotRec.value === jsVal) return slotRec;
      if ((refCounts.get(slotRec.objectId) ?? 0) > 1) {
        // Keep original defining record alive in stream for sibling MemberReference nodes
        ast.records.push(slotRec);
        return allocateStringRecord(jsVal);
      }
      slotRec.value = jsVal;
      slotRec.rawStringBytes = null;
      return slotRec;
    }

    if (slotRec.recordType === RecordType.ObjectNull && typeof jsVal === 'string') {
      return allocateStringRecord(jsVal);
    }

    if (slotRec.recordType === RecordType.ObjectNull && typeof jsVal === 'number') {
      return {
        recordType: RecordType.MemberPrimitiveTyped,
        leadingLibraries: [],
        data: {
          primitiveType: Number.isInteger(jsVal) ? PrimitiveType.Int32 : PrimitiveType.Double,
          value: jsVal,
          rawBytes: null,
        },
      };
    }

    if (slotRec.recordType === RecordType.ObjectNull && typeof jsVal === 'boolean') {
      return {
        recordType: RecordType.MemberPrimitiveTyped,
        leadingLibraries: [],
        data: {
          primitiveType: PrimitiveType.Boolean,
          value: jsVal,
          rawBytes: null,
        },
      };
    }

    if (
      slotRec.recordType !== RecordType.ObjectNull &&
      slotRec.recordType !== RecordType.ObjectNullMultiple256 &&
      slotRec.recordType !== RecordType.ObjectNullMultiple
    ) {
      reconcileObjectRecord(slotRec, jsVal);
    }

    return slotRec;
  };

  const reconcileRecordElements = (
    elements: ValueRecordAst[],
    jsArr: unknown[]
  ): ValueRecordAst[] => {
    // Expand null runs ONLY if any element inside the run became non-null
    let cursor = 0;
    let changed = false;
    const expanded: ValueRecordAst[] = [];

    for (const el of elements) {
      if (
        el.recordType === RecordType.ObjectNullMultiple256 ||
        el.recordType === RecordType.ObjectNullMultiple
      ) {
        let runModified = false;
        for (let k = 0; k < el.nullCount; k += 1) {
          const idx = cursor + k;
          if (idx < jsArr.length && jsArr[idx] !== null && jsArr[idx] !== undefined) {
            runModified = true;
            break;
          }
        }
        if (runModified) {
          changed = true;
          for (let k = 0; k < el.nullCount; k += 1) {
            const idx = cursor + k;
            const slotVal = idx < jsArr.length ? jsArr[idx] : null;
            expanded.push(
              reconcileValueSlot({ recordType: RecordType.ObjectNull, leadingLibraries: [] }, slotVal)
            );
          }
        } else {
          expanded.push(el);
        }
        cursor += el.nullCount;
      } else {
        const updated = cursor < jsArr.length ? reconcileValueSlot(el, jsArr[cursor]) : el;
        if (updated !== el) changed = true;
        expanded.push(updated);
        cursor += 1;
      }
    }

    return changed ? expanded : elements;
  };

  const reconcileObjectRecord = (rec: ObjectRecordAst, jsVal: unknown): void => {
    if (visitedObjects.has(rec.objectId)) return;
    visitedObjects.add(rec.objectId);

    switch (rec.recordType) {
      case RecordType.BinaryObjectString: {
        if (typeof jsVal === 'string' && rec.value !== jsVal) {
          rec.value = jsVal;
          rec.rawStringBytes = null;
        }
        return;
      }

      case RecordType.ArraySinglePrimitive: {
        if (!Array.isArray(jsVal)) return;
        const limit = Math.min(rec.elements.length, jsVal.length);
        for (let i = 0; i < limit; i += 1) {
          updatePrimitiveFromJs(rec.elements[i], jsVal[i]);
        }
        return;
      }

      case RecordType.ArraySingleObject:
      case RecordType.ArraySingleString: {
        if (!Array.isArray(jsVal)) return;
        rec.elements = reconcileRecordElements(rec.elements, jsVal);
        return;
      }

      case RecordType.BinaryArray: {
        if (!Array.isArray(jsVal)) return;
        const flat = rec.rank > 1 ? flattenNestedArray(jsVal, rec.rank) : jsVal;
        if (rec.primitiveElements) {
          const limit = Math.min(rec.primitiveElements.length, flat.length);
          for (let i = 0; i < limit; i += 1) {
            updatePrimitiveFromJs(rec.primitiveElements[i], flat[i]);
          }
        } else if (rec.recordElements) {
          rec.recordElements = reconcileRecordElements(rec.recordElements, flat);
        }
        return;
      }

      default: {
        if (!isPlainObject(jsVal)) return;
        for (let i = 0; i < rec.memberNames.length; i += 1) {
          const memberName = rec.memberNames[i];
          if (isDangerousKey(memberName) || memberName === '$type') continue;
          if (!Object.hasOwn(jsVal, memberName)) continue;
          const memberJsVal = jsVal[memberName];
          const slot = rec.members[i];
          if (slot.kind === 'primitive') {
            updatePrimitiveFromJs(slot.data, memberJsVal);
          } else {
            slot.record = reconcileValueSlot(slot.record, memberJsVal);
          }
        }
      }
    }
  };

  reconcileObjectRecord(rootRecord, jsonData);
}

export function attachNrbfWireMeta(target: unknown, meta: NrbfWireMeta): void {
  if (target !== null && typeof target === 'object') {
    Object.defineProperty(target, NRBF_WIRE_META, {
      value: meta,
      enumerable: false,
      configurable: true,
      writable: false,
    });
  }
}

export function decodeNrbf(
  rawBuffer: Buffer,
  options?: Pick<SaveCodecOptions, 'maxBufferSizeBytes' | 'allowLargeSaves'>
): unknown {
  const maxBytes = resolveMaxDecompressedBytes(options);
  if (maxBytes !== undefined && rawBuffer.length > maxBytes) {
    throw new SaveCodecError(
      formatSaveTooLargeCodecMessage(rawBuffer.length, maxBytes, 'Unity binary save'),
      'DECOMPRESSION_FAILED'
    );
  }

  const reader = new NrbfReader(rawBuffer);
  const ast = reader.parse();
  const projected = projectNrbfAst(ast, maxBytes);
  attachNrbfWireMeta(projected, {
    kind: 'nrbf',
    rawBuffer: Buffer.from(rawBuffer),
  });
  return projected;
}

export function encodeNrbfFromTemplate(
  templateBuffer: Buffer,
  jsonData: unknown,
  options?: Pick<SaveCodecOptions, 'maxBufferSizeBytes' | 'allowLargeSaves'>
): Buffer {
  const maxBytes = resolveMaxDecompressedBytes(options);
  if (maxBytes !== undefined && templateBuffer.length > maxBytes) {
    throw new SaveCodecError(
      formatSaveTooLargeCodecMessage(templateBuffer.length, maxBytes, 'Unity binary save'),
      'DECOMPRESSION_FAILED'
    );
  }

  const reader = new NrbfReader(templateBuffer);
  const ast = reader.parse();
  // Snapshot projectedValue on each primitive before reconciling mutations
  projectNrbfAst(ast, maxBytes);
  reconcileNrbfAst(ast, jsonData);

  const writer = new NrbfWriter();
  const out = writer.write(ast);
  if (maxBytes !== undefined && out.length > maxBytes) {
    throw new SaveCodecError(
      formatSaveTooLargeCodecMessage(out.length, maxBytes, 'Unity binary save'),
      'DECOMPRESSION_FAILED'
    );
  }
  return out;
}
