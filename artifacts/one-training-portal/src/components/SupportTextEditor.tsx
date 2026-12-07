import { useEffect, useLayoutEffect, useRef, type ClipboardEvent } from 'react';
import {
  sanitizeSupportTextMarkup, serializeSupportTextEditor, supportTextEditorHtml,
} from '../lib/support-text';

export function SupportTextEditor({
  id, labelId, value, onChange,
}: {
  id: string;
  labelId: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const editorRef = useRef<HTMLDivElement>(null);
  const lastValue = useRef(value);
  const initialHtml = useRef(supportTextEditorHtml(value));

  useLayoutEffect(() => {
    if (editorRef.current) editorRef.current.innerHTML = initialHtml.current;
  }, []);

  useEffect(() => {
    if (value === lastValue.current) return;
    const editor = editorRef.current;
    if (editor && document.activeElement !== editor) {
      editor.innerHTML = supportTextEditorHtml(value);
      lastValue.current = value;
    }
  }, [value]);

  const publishEdit = () => {
    const editor = editorRef.current;
    if (!editor) return;
    const nextValue = serializeSupportTextEditor(editor);
    lastValue.current = nextValue;
    onChange(nextValue);
  };

  const pasteHtml = (event: ClipboardEvent<HTMLDivElement>) => {
    const pastedHtml = event.clipboardData.getData('text/html');
    if (!pastedHtml) return;
    event.preventDefault();

    const editor = editorRef.current;
    if (!editor) return;
    const safeHtml = sanitizeSupportTextMarkup(pastedHtml);
    if (!safeHtml.trim()) return;

    const template = document.createElement('template');
    template.innerHTML = safeHtml;
    const selection = window.getSelection();
    let range = selection?.rangeCount ? selection.getRangeAt(0) : null;
    if (!range || !editor.contains(range.startContainer)) {
      editor.focus();
      range = document.createRange();
      range.selectNodeContents(editor);
      range.collapse(false);
    }
    range.deleteContents();
    range.insertNode(template.content);
    range.collapse(false);
    selection?.removeAllRanges();
    selection?.addRange(range);
    publishEdit();
  };

  return <div
    ref={editorRef}
    id={id}
    className="support-text-editor"
    role="textbox"
    aria-multiline="true"
    aria-labelledby={labelId}
    tabIndex={0}
    contentEditable
    suppressContentEditableWarning
    spellCheck
    data-testid={id}
    onInput={publishEdit}
    onPaste={pasteHtml}
  />;
}
