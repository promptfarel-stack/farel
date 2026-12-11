export interface ColumnDef<T = unknown> {
  readonly __type?: T;
  readonly tableName: string;
  readonly propName: string;
  readonly dbName: string;
  readonly isPrimary: boolean;
  readonly isSerial: boolean;
  readonly isUnique: boolean;
  readonly isNotNull: boolean;
  readonly hasDefault: boolean;
  readonly defaultValue?: unknown;
  readonly defaultNow: boolean;
}

class ColumnBuilder<T> {
  private def: Omit<ColumnDef<T>, 'tableName' | 'propName'>;

  constructor(dbName: string, isSerial = false) {
    this.def = {
      dbName,
      isPrimary: false,
      isSerial,
      isUnique: false,
      isNotNull: isSerial,
      hasDefault: false,
      defaultNow: false,
    };
  }

  primaryKey(): ColumnBuilder<Exclude<T, null>> {
    this.def = { ...this.def, isPrimary: true, isNotNull: true };
    return this as unknown as ColumnBuilder<Exclude<T, null>>;
  }

  notNull(): ColumnBuilder<Exclude<T, null>> {
    this.def = { ...this.def, isNotNull: true };
    return this as unknown as ColumnBuilder<Exclude<T, null>>;
  }

  unique(): this {
    this.def = { ...this.def, isUnique: true };
    return this;
  }

  default(val: Exclude<T, null>): ColumnBuilder<Exclude<T, null>> {
    this.def = { ...this.def, hasDefault: true, defaultValue: val };
    return this as unknown as ColumnBuilder<Exclude<T, null>>;
  }

  defaultNow(): ColumnBuilder<Exclude<T, null>> {
    this.def = { ...this.def, hasDefault: true, defaultNow: true };
    return this as unknown as ColumnBuilder<Exclude<T, null>>;
  }

  $type<U>(): ColumnBuilder<U> {
    return this as unknown as ColumnBuilder<U>;
  }

  build(tableName: string, propName: string): ColumnDef<T> {
    return {
      ...this.def,
      tableName,
      propName,
    };
  }
}

export function serial(dbName: string): ColumnBuilder<number> {
  return new ColumnBuilder<number>(dbName, true);
}

export function integer(dbName: string): ColumnBuilder<number | null> {
  return new ColumnBuilder<number | null>(dbName, false);
}

export function text(dbName: string): ColumnBuilder<string | null> {
  return new ColumnBuilder<string | null>(dbName, false);
}

export function jsonb(dbName: string): ColumnBuilder<unknown> {
  return new ColumnBuilder<unknown>(dbName, false);
}

export function timestamp(dbName: string): ColumnBuilder<Date> {
  return new ColumnBuilder<Date>(dbName, false);
}

type InferColumnType<B> = B extends ColumnBuilder<infer T> ? T : unknown;

export type TableColumns<TCols extends Record<string, ColumnBuilder<any>>> = {
  [K in keyof TCols]: ColumnDef<InferColumnType<TCols[K]>>;
};

export interface TableDef<
  TName extends string = string,
  TCols extends Record<string, ColumnBuilder<any>> = Record<string, ColumnBuilder<any>>,
> {
  readonly __tableName: TName;
  readonly __columns: Record<string, ColumnDef>;
  readonly $inferSelect: { [K in keyof TCols]: InferColumnType<TCols[K]> };
}

export function pgTable<TName extends string, TCols extends Record<string, ColumnBuilder<any>>>(
  tableName: TName,
  columns: TCols,
): TableDef<TName, TCols> & TableColumns<TCols> {
  const builtCols: Record<string, ColumnDef> = {};
  for (const [propName, builder] of Object.entries(columns)) {
    builtCols[propName] = builder.build(tableName, propName);
  }
  const tableObj: Record<string, unknown> = {
    __tableName: tableName,
    __columns: builtCols,
  };
  for (const [propName, colDef] of Object.entries(builtCols)) {
    tableObj[propName] = colDef;
  }
  return tableObj as TableDef<TName, TCols> & TableColumns<TCols>;
}

export interface EqCondition {
  kind: 'eq';
  column: ColumnDef;
  value: unknown;
}

export interface OrderByClause {
  kind: 'order';
  column: ColumnDef;
  direction: 'asc' | 'desc';
}

export interface SqlExpression<T = unknown> {
  readonly __sqlType?: T;
  kind: 'sql';
  strings: readonly string[];
  values: readonly unknown[];
  raw?: string;
}

export type WhereCondition = EqCondition | SqlExpression;

export function eq<T>(column: ColumnDef<T>, value: T | Exclude<T, null>): EqCondition {
  return { kind: 'eq', column, value };
}

export function desc(column: ColumnDef): OrderByClause {
  return { kind: 'order', column, direction: 'desc' };
}

export function asc(column: ColumnDef): OrderByClause {
  return { kind: 'order', column, direction: 'asc' };
}

export function sql<T = unknown>(
  strings: TemplateStringsArray,
  ...values: unknown[]
): SqlExpression<T> {
  return { kind: 'sql', strings, values };
}

sql.raw = function rawSql<T = unknown>(raw: string): SqlExpression<T> {
  return { kind: 'sql', strings: [raw], values: [], raw };
};
