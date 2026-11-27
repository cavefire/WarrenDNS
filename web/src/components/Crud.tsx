import { isValidElement, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Button, DropdownMenu, Table } from '@cloudflare/kumo';
import { DotsThreeIcon, PencilSimpleIcon, PlusIcon, TrashIcon } from '@phosphor-icons/react';
import { api } from '../api';
import { BoxStrip, Confirm, DocsLink, Empty, FormError, ListToolbar, LoadState, Modal, NoMatches, TableBox, Toggle, errMsg, focusWhenLost, useCan, useLoad, useToast } from './ui';

const snapshot = (v: unknown) =>
  JSON.stringify(v, (_k, x: unknown) =>
    x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : x
  );

export interface Column<T> {
  label: string;
  render: (item: T) => ReactNode;
  width?: number | string;
  className?: string;
  text?: (item: T) => string;
}

function textOf(node: ReactNode): string {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number' || typeof node === 'bigint') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join(' ');
  if (isValidElement<{ children?: ReactNode }>(node)) return textOf(node.props.children);
  return '';
}

export function RowMenu({ label, onEdit, onDelete, deleteLabel = 'Delete', children }: { label: string; onEdit?: () => void; onDelete?: () => void; deleteLabel?: string; children?: ReactNode }) {
  return (
    <DropdownMenu>
      <DropdownMenu.Trigger render={<Button variant='ghost' size='sm' shape='square' className='text-kumo-subtle' icon={<DotsThreeIcon size={16} weight='bold' />} aria-label={`Actions for ${label}`} />} />
      <DropdownMenu.Content align='end'>
        {onEdit && (
          <DropdownMenu.Item icon={<PencilSimpleIcon />} onClick={onEdit}>
            Edit
          </DropdownMenu.Item>
        )}
        {children}
        {onDelete && (
          <>
            {(onEdit || children) && <DropdownMenu.Separator />}
            <DropdownMenu.Item icon={<TrashIcon />} variant='danger' onClick={onDelete}>
              {deleteLabel}
            </DropdownMenu.Item>
          </>
        )}
      </DropdownMenu.Content>
    </DropdownMenu>
  );
}

export function CrudCard<T extends { id: string }>({
  path,
  title,
  desc,
  docs,
  columns,
  blank,
  form,
  label,
  addLabel,
  emptyIcon,
  emptyText,
  toggle,
  valid,
  rowLabel,
  actions,
  searchPlaceholder,
}: {
  path: string;
  title: string;
  desc?: ReactNode;
  docs?: string;
  columns: Column<T>[];
  blank: () => T;
  form: (item: T, set: (p: Partial<T>) => void) => ReactNode;
  label: (item: T) => string;
  addLabel: string;
  emptyIcon: ReactNode;
  emptyText: ReactNode;
  toggle?: { get: (t: T) => boolean; set: (t: T, v: boolean) => T };
  valid?: (item: T) => boolean;
  rowLabel?: (item: T) => string;
  actions?: ReactNode;
  searchPlaceholder?: string;
}) {
  const { data, error: loadError, reload } = useLoad(() => api.get<T[]>(path), [path]);
  const admin = useCan('cluster_admin');
  const toast = useToast();
  const [editing, setEditing] = useState<T | null>(null);
  const [original, setOriginal] = useState('');
  const [deleting, setDeleting] = useState<T | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const formId = useId();
  const cardId = useId();
  const [q, setQ] = useState('');
  const formRef = useRef<HTMLFormElement>(null);
  // native constraints (required, min/max, pattern) only show up in the DOM
  const [fieldsOk, setFieldsOk] = useState(true);
  useLayoutEffect(() => {
    if (editing) setFieldsOk(formRef.current?.checkValidity() ?? true);
  });
  const changed = !!editing && (!editing.id || snapshot(editing) !== original);
  const ok = !!editing && changed && fieldsOk && (valid?.(editing) ?? true);

  const save = async () => {
    if (!editing || !ok || busy || formRef.current?.checkValidity() === false) return;
    setBusy(true);
    setError('');
    try {
      if (editing.id) await api.put(`${path}/${editing.id}`, editing);
      else await api.post(path, editing);
      toast(`${label(editing)} ${editing.id ? 'saved' : 'added'}`);
      setEditing(null);
      reload();
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  const flip = async (item: T, v: boolean) => {
    try {
      await api.put(`${path}/${item.id}`, toggle!.set(item, v));
      reload();
    } catch (e) {
      toast(errMsg(e), true);
    }
  };

  const add = () => {
    setError('');
    setEditing(blank());
  };

  const ql = q.trim().toLowerCase();
  const rows = data && ql ? data.filter((item) => columns.some((c) => (c.text ? c.text(item) : textOf(c.render(item))).toLowerCase().includes(ql))) : data;
  const what = title.toLowerCase();

  return (
    <ListToolbar
      search={{ value: q, onChange: setQ, placeholder: searchPlaceholder ?? `Search ${what}` }}
      actions={actions}
      primary={
        admin && (
          <Button variant='primary' icon={<PlusIcon />} onClick={add} data-crud-add={cardId}>
            {addLabel}
          </Button>
        )
      }
    >
      <TableBox>
        <section aria-labelledby={`${cardId}-title`}>
          <BoxStrip>
            <h2 id={`${cardId}-title`} className='min-w-0 flex-1 text-base leading-6 font-medium text-kumo-subtle'>
              {title}
            </h2>
            {docs && <DocsLink path={docs} compact />}
          </BoxStrip>
          {desc && <div className='text-block border-t border-kumo-fill px-4 py-3 leading-normal text-kumo-subtle'>{desc}</div>}
          {!data || !rows ? (
            <LoadState error={loadError} retry={reload} what={what} />
          ) : data.length === 0 ? (
            <div className='border-t border-kumo-fill'>
              <Empty icon={emptyIcon} title={`No ${what} yet`}>
                {emptyText}
              </Empty>
            </div>
          ) : rows.length === 0 ? (
            <NoMatches>No {what} match your search.</NoMatches>
          ) : (
            <>
              <div className='overflow-x-auto border-t border-kumo-fill'>
                <Table>
                  <Table.Header>
                    <Table.Row>
                      {toggle && <Table.Head className='w-18'>On</Table.Head>}
                      {columns.map((c) => (
                        <Table.Head key={c.label} style={{ width: c.width }}>
                          {c.label}
                        </Table.Head>
                      ))}
                      {admin && (
                        <Table.Head className='w-14'>
                          <span className='sr-only'>Actions</span>
                        </Table.Head>
                      )}
                    </Table.Row>
                  </Table.Header>
                  <Table.Body>
                    {rows.map((item) => (
                      <Table.Row key={item.id} data-crud={cardId} data-row={item.id}>
                        {toggle && (
                          <Table.Cell>
                            <Toggle ariaLabel={`${(rowLabel ?? label)(item)} enabled`} checked={toggle.get(item)} disabled={!admin} onChange={(v) => flip(item, v)} />
                          </Table.Cell>
                        )}
                        {columns.map((c) => (
                          <Table.Cell key={c.label} className={c.className}>
                            {c.render(item)}
                          </Table.Cell>
                        ))}
                        {admin && (
                          <Table.Cell className='text-right'>
                            <RowMenu
                              label={(rowLabel ?? label)(item)}
                              onEdit={() => {
                                setError('');
                                const copy = structuredClone(item);
                                setOriginal(snapshot(copy));
                                setEditing(copy);
                              }}
                              onDelete={() => setDeleting(item)}
                            />
                          </Table.Cell>
                        )}
                      </Table.Row>
                    ))}
                  </Table.Body>
                </Table>
              </div>
              <div className='border-t border-kumo-fill px-4 py-2.5 text-kumo-subtle'>
                Showing 1–{rows.length} of {data.length}
              </div>
            </>
          )}
        </section>
      </TableBox>
      {editing && (
        <Modal
          title={editing.id ? `Edit ${label(editing)}` : addLabel}
          onClose={() => setEditing(null)}
          footer={
            <>
              <Button onClick={() => setEditing(null)}>Cancel</Button>
              {/* submit button so Enter in a text field saves, only while Save is enabled */}
              <Button type='submit' form={formId} variant='primary' loading={busy} disabled={!ok}>
                Save
              </Button>
            </>
          }
        >
          <FormError>{error}</FormError>
          <form
            id={formId}
            ref={formRef}
            noValidate
            className='flex flex-col gap-4'
            onSubmit={(e) => {
              e.preventDefault();
              save();
            }}
          >
            {form(editing, (p) => setEditing({ ...editing, ...p }))}
          </form>
        </Modal>
      )}
      {deleting && (
        <Confirm
          title={`Delete ${label(deleting)}?`}
          onClose={() => setDeleting(null)}
          onConfirm={async () => {
            // row is gone with its ⋯ button: next row's, else previous, else Add
            const i = rows?.findIndex((x) => x.id === deleting.id) ?? -1;
            const near = rows?.[i + 1]?.id ?? rows?.[i - 1]?.id;
            await api.del(`${path}/${deleting.id}`);
            toast(`${label(deleting)} deleted`);
            await reload();
            focusWhenLost(
              () =>
                (near !== undefined && document.querySelector<HTMLElement>(`[data-crud="${cardId}"][data-row="${CSS.escape(near)}"] button[aria-label^="Actions for"]`)) ||
                document.querySelector<HTMLElement>(`[data-crud-add="${cardId}"]`)
            );
          }}
        >
          The change applies to every node immediately.
        </Confirm>
      )}
    </ListToolbar>
  );
}
