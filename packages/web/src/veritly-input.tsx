import { type ChangeEvent, useEffect, useRef, useState } from 'react';

export function VeritlyInput(props: {
  value: string | number;
  change: (value: string) => void;
  type?: string;
  readOnly?: boolean;
  required?: boolean;
  multiline?: boolean;
  rows?: number;
  maxLength?: number;
  min?: number;
  max?: number;
}) {
  const [value, update] = useState(props.value);
  const pending = useRef<{
    value: string;
    change: (value: string) => void;
  }>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const flush = () => {
    clearTimeout(timer.current);
    const item = pending.current;
    pending.current = undefined;
    if (item) item.change(item.value);
  };
  useEffect(() => update(props.value), [props.value]);
  useEffect(() => () => flush(), []);
  const input = {
    value,
    readOnly: props.readOnly,
    required: props.required,
    maxLength: props.maxLength,
    onBlur: flush,
    onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      update(event.target.value);
      pending.current = { value: event.target.value, change: props.change };
      clearTimeout(timer.current);
      timer.current = setTimeout(flush, 400);
    },
  };
  if (props.multiline) return <textarea {...input} rows={props.rows} />;
  return <input {...input} type={props.type} min={props.min} max={props.max} />;
}
