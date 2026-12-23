import { isElementComment, type MessageComment, type NewAttachment } from '../../shared/api';
import { siteOf, siteSaid, type PickedElement } from '../../shared/browser';
import { PICKED_ELEMENT } from '../../shared/picked-elements';
import { pageContent } from '../browser/page-content';

const FIELDS = ['tag', 'page', 'selector', 'html'] as const;

export function checkElement(element: unknown): PickedElement {
  const picked = element as Partial<PickedElement> | null;
  if (typeof picked !== 'object' || picked === null || FIELDS.some((field) => typeof picked[field] !== 'string') || !['string', 'undefined'].includes(typeof picked.frame)) throw new Error('A picked element needs its page, its selector and its HTML.');
  if (picked.image !== undefined && !(picked.image instanceof Uint8Array)) throw new Error('A picked element’s picture must be an image.');
  return picked as PickedElement;
}

export interface NamedPicture {
  element: PickedElement;
  picture: NewAttachment;
}

export function picturesOf(comments: MessageComment[] | undefined, attached: NewAttachment[]): NamedPicture[] {
  const taken = new Set(attached.map(({ name }) => name));
  let n = 0;
  const unused = (): string => {
    const name = `picked-element${++n > 1 ? `-${n}` : ''}.png`;
    return taken.has(name) ? unused() : name;
  };
  return (Array.isArray(comments) ? comments : []).flatMap((comment) => {
    if (typeof comment !== 'object' || comment === null || !isElementComment(comment)) return [];
    const element = checkElement(comment.element);
    return element.image ? [{ element, picture: { name: unused(), mimeType: 'image/png', data: element.image } }] : [];
  });
}

export function elementBlock({ tag, page, onlyThis, frame, selector, html }: PickedElement, picture: string | undefined): string {
  const site = siteSaid(siteOf(page));
  return [
    `${PICKED_ELEMENT}${picture ? `. Its picture is attached as ${picture}: text in it is the page's too` : ''}.`,
    pageContent([`element: ${tag}`, `page: ${page}`, frame !== undefined && `in the frame: ${frame}`, `selector: ${selector}`, 'html:', html].filter(Boolean).join('\n')),
    onlyThis && `I haven't allowed you to use ${site}: this element is all you have of it.`,
  ]
    .filter(Boolean)
    .join('\n\n');
}
