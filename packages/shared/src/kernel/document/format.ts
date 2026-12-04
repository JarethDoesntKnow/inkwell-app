import type { ColumnsVariant, ElementType } from './elementTypes.js';

/**
 * Element format. All measurements are in inches; text is set in 12pt
 * Courier Prime, i.e. 10 characters per inch and 6 lines per inch.
 */
export interface ElementFormat {
  id: ElementType;
  label: string;
  /** Left edge measured from the left edge of the page. */
  marginLeft: number;
  /** Text block width. */
  width: number;
  uppercase?: boolean;
  /** Blank lines before the element (suppressed at the top of a page). */
  spaceBefore: number;
  /** 1 = single, 2 = double spaced. */
  lineSpacing?: number;
  align?: 'left' | 'center' | 'right';
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  /** Printed around the text, e.g. "(" and ")" for stage directions. */
  prefix?: string;
  suffix?: string;
  /** Printed in PDF/print output (notes, sections and synopses are not, by default). */
  print?: boolean;
  /** Element created on Enter at the end of this element. */
  next?: ElementType;
  /** Element this one becomes on Tab (when empty) and Shift+Tab. */
  tab?: ElementType;
  shiftTab?: ElementType;
  /** Start this element on a new page. */
  pageBreakBefore?: boolean;
  /** Keyboard shortcut digit (Ctrl/Cmd+Alt+digit). */
  key?: string;
  /** Custom (user-defined) line type. */
  custom?: boolean;
}

export interface PageSetup {
  pageWidth: number;
  pageHeight: number;
  marginTop: number;
  marginBottom: number;
  /** y position of the header line (page number / revision header). */
  headerY: number;
  /** x of right edge for page numbers. */
  pageNumberRight: number;
  /** x of the revision asterisk column. */
  revisionMarkX: number;
  /** x of left/right scene numbers. */
  sceneNumberLeftX: number;
  sceneNumberRightX: number;
}

export interface Format {
  id: string;
  name: string;
  description: string;
  page: PageSetup;
  elements: Record<string, ElementFormat>;
  /** Order of the element-type menu. */
  order: ElementType[];
  /** Automatic (CONT'D) on consecutive speeches. */
  autoContd: boolean;
  /** (MORE)/(CONT'D) when dialogue breaks across a page. */
  moreContd: boolean;
  sceneNumberSide: 'left' | 'right' | 'both' | 'none';
  /** Multi-column layout for this template, if any. */
  columns?: ColumnsVariant;
  /** Print scene headings with the scene "letter" style used by multi-cams. */
  firstPageNumber: boolean;
}
