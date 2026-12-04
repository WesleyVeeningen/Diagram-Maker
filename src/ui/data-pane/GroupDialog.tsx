// Create or edit a group: pick members, name the group, repeat. Members left over keep their
// own name, or go to "Other". A member is in one group at most (assignMembers).
import { useState } from 'react';
import {
    assignMembers,
    freeFieldName,
    newGroupField,
    OTHER_LABEL,
} from '../../calc/params/index.ts';
import type { DataSource, Field, GroupField, Parameter, Scalar } from '../../spec/index.ts';
import { Icon } from '../shell/Icon.tsx';
import { addFieldCommand, replaceFieldCommand } from './commands.ts';
import { Dialog, FormRow } from './Dialog.tsx';
import { memberText, useMembers } from './members.ts';
import { useRunCommand } from './run.ts';

interface GroupDialogProps {
    dataSource: DataSource;
    of: Field;
    group?: GroupField;
    parameters: Parameter[];
    onClose(): void;
}

// Members are Scalars; null and numbers need a stable key for checkboxes
const keyOf = (value: Scalar) => JSON.stringify(value);

export function GroupDialog({ dataSource, of, group, parameters, onClose }: GroupDialogProps) {
    const run = useRunCommand();
    const members = useMembers(dataSource, of.id, parameters);
    const [name, setName] = useState(
        group?.name ?? freeFieldName(dataSource, `${of.name} (group)`),
    );
    const [groups, setGroups] = useState<GroupField['groups']>(group?.groups ?? []);
    const [includeOther, setIncludeOther] = useState(group?.includeOther ?? false);
    const [picked, setPicked] = useState<Set<string>>(new Set());
    const [label, setLabel] = useState('');
    const [error, setError] = useState<string>();

    const groupOfMember = new Map<string, string>();
    for (const g of groups) for (const m of g.members) groupOfMember.set(keyOf(m), g.label);
    const values = members.status === 'ready' ? members.value.values : [];

    function toggle(value: Scalar) {
        const key = keyOf(value);
        const next = new Set(picked);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        setPicked(next);
    }

    function groupPicked() {
        const chosen = values.filter((value) => picked.has(keyOf(value)));
        const text = label.trim() || chosen.map(memberText).join(', ');
        if (chosen.length === 0 || !text) return;
        setGroups(assignMembers(groups, text, chosen));
        setPicked(new Set());
        setLabel('');
    }

    let problem: string | undefined;
    if (!name.trim()) problem = 'Give the group field a name';
    else if (groups.length === 0) problem = 'Pick members and group them first';

    function submit() {
        const field = newGroupField(of, groups, includeOther, name);
        const command = group
            ? replaceFieldCommand(dataSource.id, { ...field, id: group.id } as GroupField)
            : addFieldCommand(dataSource.id, field);
        const failed = run(command);
        if (failed) setError(failed);
        else onClose();
    }

    return (
        <Dialog
            title={group ? `Edit ${group.name}` : `Create a group of ${of.name}`}
            submitLabel={group ? 'Save' : 'Create'}
            problem={problem ?? error}
            onSubmit={submit}
            onClose={onClose}
            wide
            testId="group-dialog"
        >
            <FormRow label="Name" htmlFor="group-name">
                <input
                    id="group-name"
                    className="dm-input"
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    autoComplete="off"
                />
            </FormRow>
            <div className="dm-split">
                <section aria-label="Members" className="dm-split-pane">
                    <h3 className="dm-caps">Members</h3>
                    <MemberChecklist
                        status={members.status}
                        values={values}
                        isChecked={(value) => picked.has(keyOf(value))}
                        tagOf={(value) => groupOfMember.get(keyOf(value))}
                        onToggle={toggle}
                    />
                    <div className="dm-inline-form">
                        <input
                            className="dm-input"
                            aria-label="Group label"
                            placeholder="Label for the picked members"
                            value={label}
                            onChange={(event) => setLabel(event.target.value)}
                            onKeyDown={(event) => {
                                if (event.key === 'Enter') {
                                    event.preventDefault();
                                    groupPicked();
                                }
                            }}
                        />
                        <button
                            type="button"
                            className="dm-btn"
                            disabled={picked.size === 0}
                            onClick={groupPicked}
                        >
                            Group
                        </button>
                    </div>
                </section>
                <section aria-label="Groups" className="dm-split-pane">
                    <h3 className="dm-caps">Groups</h3>
                    {groups.length === 0 ? (
                        <p className="dm-empty-note">Tick members on the left and press Group.</p>
                    ) : (
                        <ul className="dm-group-list">
                            {groups.map((g) => (
                                <li key={g.label}>
                                    <span className="dm-group-label">{g.label}</span>
                                    <span className="dm-group-members">
                                        {g.members.map(memberText).join(', ')}
                                    </span>
                                    <button
                                        type="button"
                                        className="dm-btn is-icon"
                                        aria-label={`Ungroup ${g.label}`}
                                        onClick={() =>
                                            setGroups(groups.filter((x) => x.label !== g.label))
                                        }
                                    >
                                        <Icon name="close" size={12} />
                                    </button>
                                </li>
                            ))}
                        </ul>
                    )}
                    <label className="dm-check">
                        <input
                            type="checkbox"
                            checked={includeOther}
                            onChange={(event) => setIncludeOther(event.target.checked)}
                        />
                        Put every other member in “{OTHER_LABEL}”
                    </label>
                </section>
            </div>
        </Dialog>
    );
}

// A scrolling list of members with checkboxes, shared with the set dialog
export function MemberChecklist({
    status,
    values,
    isChecked,
    tagOf,
    onToggle,
}: {
    status: 'loading' | 'ready' | 'failed';
    values: Scalar[];
    isChecked(value: Scalar): boolean;
    tagOf?(value: Scalar): string | undefined;
    onToggle(value: Scalar): void;
}) {
    if (status === 'loading') return <p className="dm-empty-note">Reading members…</p>;
    if (status === 'failed') return <p className="dm-empty-note">Couldn’t read the members.</p>;
    return (
        <ul className="dm-checklist" role="list">
            {values.map((value) => {
                const tag = tagOf?.(value);
                return (
                    <li key={keyOf(value)}>
                        <label className="dm-check">
                            <input
                                type="checkbox"
                                checked={isChecked(value)}
                                onChange={() => onToggle(value)}
                            />
                            <span className={value === null ? 'dm-member is-null' : 'dm-member'}>
                                {memberText(value)}
                            </span>
                            {tag ? <span className="dm-field-tag">{tag}</span> : null}
                        </label>
                    </li>
                );
            })}
        </ul>
    );
}
