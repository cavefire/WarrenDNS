import { useState, type ReactNode } from 'react';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { api } from '../api';
import { Card, Confirm, Empty, FormError, LoadState, Modal, errMsg, toggleClass, toggleInputClass, toggleTrackClass, useIsAdmin, useLoad, useToast } from './ui';

export interface Column<T> {
  label: string;
  render: (item: T) => ReactNode;
  width?: number | string;
  className?: string;
}

// GET/POST path, PUT/DELETE path/{id}
export function CrudCard<T extends { id: string }>({
  path,
  title,
  desc,
  columns,
  blank,
  form,
  label,
  addLabel,
  emptyIcon,
  emptyText,
  toggle,
}: {
  path: string;
  title: string;
  desc?: ReactNode;
  columns: Column<T>[];
  blank: () => T;
  form: (item: T, set: (p: Partial<T>) => void) => ReactNode;
  label: (item: T) => string;
  addLabel: string;
  emptyIcon: ReactNode;
  emptyText: ReactNode;
  toggle?: { get: (t: T) => boolean; set: (t: T, v: boolean) => T };
}) {
  const { data, error: loadError, reload } = useLoad(() => api.get<T[]>(path), [path]);
  const admin = useIsAdmin();
  const toast = useToast();
  const [editing, setEditing] = useState<T | null>(null);
  const [deleting, setDeleting] = useState<T | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const save = async () => {
    if (!editing) return;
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

  return (
    <Card
      title={title}
      sub={desc}
      actions={
        admin && (
          <button
            className='btn btn-primary'
            onClick={() => {
              setError('');
              setEditing(blank());
            }}
          >
            <Plus /> {addLabel}
          </button>
        )
      }
    >
      {!data ? (
        <LoadState error={loadError} retry={reload} what={title.toLowerCase()} />
      ) : data.length === 0 ? (
        <Empty icon={emptyIcon} title={`No ${title.toLowerCase()} yet`}>
          {emptyText}
        </Empty>
      ) : (
        <div className='overflow-x-auto'>
          <table className='tbl'>
            <thead>
              <tr>
                {toggle && <th className='w-[70px]'>On</th>}
                {columns.map((c) => (
                  <th key={c.label} style={{ width: c.width }}>
                    {c.label}
                  </th>
                ))}
                <th className='w-[110px]'>
                  <span className='sr-only'>Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {data.map((item) => (
                <tr key={item.id} className='hover:bg-[#fafbfc]'>
                  {toggle && (
                    <td>
                      <label className={toggleClass} title={toggle.get(item) ? 'Enabled' : 'Disabled'}>
                        <input type='checkbox' className={toggleInputClass} aria-label={`${label(item)} enabled`} checked={toggle.get(item)} disabled={!admin} onChange={(e) => flip(item, e.target.checked)} />
                        <span className={toggleTrackClass} />
                      </label>
                    </td>
                  )}
                  {columns.map((c) => (
                    <td key={c.label} className={c.className}>
                      {c.render(item)}
                    </td>
                  ))}
                  <td className='text-right whitespace-nowrap'>
                    {admin && (
                      <>
                        <button
                          className='btn btn-ghost btn-sm btn-icon'
                          aria-label={`Edit ${label(item)}`}
                          title='Edit'
                          onClick={() => {
                            setError('');
                            setEditing(structuredClone(item));
                          }}
                        >
                          <Pencil />
                        </button>
                        <button className='btn btn-ghost btn-sm btn-icon' aria-label={`Delete ${label(item)}`} title='Delete' onClick={() => setDeleting(item)}>
                          <Trash2 />
                        </button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {editing && (
        <Modal
          title={editing.id ? `Edit ${label(editing)}` : addLabel}
          onClose={() => setEditing(null)}
          footer={
            <>
              <button className='btn' onClick={() => setEditing(null)}>
                Cancel
              </button>
              <button className='btn btn-primary' disabled={busy} onClick={save}>
                Save
              </button>
            </>
          }
        >
          <FormError>{error}</FormError>
          <div className='flex flex-col gap-2.5' onKeyDown={(e) => e.key === 'Enter' && !(e.target instanceof HTMLTextAreaElement) && save()}>
            {form(editing, (p) => setEditing({ ...editing, ...p }))}
          </div>
        </Modal>
      )}
      {deleting && (
        <Confirm
          title={`Delete ${label(deleting)}?`}
          onClose={() => setDeleting(null)}
          onConfirm={async () => {
            await api.del(`${path}/${deleting.id}`);
            toast(`${label(deleting)} deleted`);
            reload();
          }}
        >
          The change applies to every node immediately.
        </Confirm>
      )}
    </Card>
  );
}
