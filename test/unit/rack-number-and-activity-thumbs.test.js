import { describe, it, expect, beforeEach } from 'vitest';
import { loadCodeGs, loadIndexHtmlScript, fakePropertiesService } from '../support/loadGasSource.js';

// ── Server: getBooks() must reveal "Rack Number" to admins only ─────────────

// Minimal in-memory stand-in for a Sheet: just the read methods getBooks uses.
function fakeSheet(rows) {
  const width = Math.max(...rows.map(r => r.length));
  const grid = rows.map(r => [...r, ...Array(width - r.length).fill('')]);
  const slice = (r, c, nr, nc) => grid.slice(r - 1, r - 1 + nr).map(row => row.slice(c - 1, c - 1 + nc));
  return {
    getLastRow: () => grid.length,
    getLastColumn: () => width,
    getRange: (r, c, nr = 1, nc = 1) => ({
      getValues: () => slice(r, c, nr, nc),
      getDisplayValues: () => slice(r, c, nr, nc).map(row => row.map(String))
    }),
    getDataRange: () => ({
      getValues: () => grid.map(r => [...r]),
      getDisplayValues: () => grid.map(r => r.map(String))
    })
  };
}

// "Rack Number" is inserted RIGHT AFTER "Book no." — i.e. mid-sheet, which is
// exactly the placement the library owner asked about.
const HEADER_WITH_RACK = ['Sr. No.', 'Language', 'Book no.', 'Rack Number', 'Age group', 'Book name', 'Category', 'Issued to', 'Author', 'Status', 'Image Name'];
const HEADER_WITHOUT_RACK = HEADER_WITH_RACK.filter(h => h !== 'Rack Number');

function fakeFolder(files) {
  const iter = items => { let i = 0; return { hasNext: () => i < items.length, next: () => items[i++] }; };
  return {
    getFiles: () => iter(files.map(f => ({ getName: () => f.name, getId: () => f.id }))),
    getFolders: () => iter([])
  };
}

function loadAppWithSheet(rows) {
  const sheet = fakeSheet(rows);
  const app = loadCodeGs({
    PropertiesService: fakePropertiesService({ ADMIN_PASSWORD: 'pw' }),
    SpreadsheetApp: { openById: () => ({ getSheetByName: () => sheet }) },
    // Anonymous visitors only get books WITH a cover, so give E0001 one.
    DriveApp: { getFolderById: () => fakeFolder([{ name: 'E0001.jpg', id: 'fake-e0001' }]) }
  });
  const token = 'admin-token-1';
  app.CacheService.getScriptCache().put(app.adminSessionKey_(token), '1', 7200);
  return { app, token };
}

describe('getBooks — Rack Number is admin-only', () => {
  const rows = [
    HEADER_WITH_RACK,
    ['1', 'english', 'E0001', 'A-3', '3-5', 'The Gruffalo', 'Picture Book', '', 'Julia Donaldson', 'Available', 'E0001.jpg'],
    ['2', 'english', 'E0002', '  B-12 ', '8-12', 'Matilda', 'Fiction', '', 'Roald Dahl', 'Available', '']
  ];

  it('returns the trimmed rack number for each book to an admin session', () => {
    const { app, token } = loadAppWithSheet(rows);
    const res = app.getBooks(null, token, null);
    expect(res.success).toBe(true);
    const byNo = Object.fromEntries(res.books.map(b => [b.bookNo, b.rackNumber]));
    expect(byNo).toEqual({ E0001: 'A-3', E0002: 'B-12' });
  });

  it('returns an empty rack number to an anonymous visitor', () => {
    const { app } = loadAppWithSheet(rows);
    const res = app.getBooks(null, null, null);
    expect(res.success).toBe(true);
    expect(res.books.length).toBeGreaterThan(0);
    res.books.forEach(b => expect(b.rackNumber).toBe(''));
    expect(JSON.stringify(res)).not.toContain('A-3');
  });

  it('does not leak rack numbers via the shared public cache after an admin load', () => {
    const { app, token } = loadAppWithSheet(rows);
    app.getBooks(null, token, null);            // admin load first
    const res = app.getBooks(null, null, null); // then a public visitor
    expect(JSON.stringify(res)).not.toContain('A-3');
    expect(JSON.stringify(res)).not.toContain('B-12');
  });

  it('keeps working (empty rack numbers) when the sheet has no Rack Number column yet', () => {
    const { app, token } = loadAppWithSheet([
      HEADER_WITHOUT_RACK,
      ['1', 'english', 'E0001', '3-5', 'The Gruffalo', 'Picture Book', '', 'Julia Donaldson', 'Available', '']
    ]);
    const res = app.getBooks(null, token, null);
    expect(res.success).toBe(true);
    expect(res.books[0].bookName).toBe('The Gruffalo');
    expect(res.books[0].rackNumber).toBe('');
  });

  it('still reads every other column correctly with the new column inserted mid-sheet', () => {
    const { app, token } = loadAppWithSheet(rows);
    const gruffalo = app.getBooks(null, token, null).books.find(b => b.bookNo === 'E0001');
    expect(gruffalo).toMatchObject({
      language: 'english', ageGroup: '3-5', bookName: 'The Gruffalo',
      category: 'Picture Book', author: 'Julia Donaldson', status: 'Available'
    });
  });
});

// ── Client: activity rows show the cover; rack number only for admins ───────

describe('Activity log rows — book image and admin-only rack number', () => {
  let app;
  const books = [
    { bookNo: 'E0068', bookName: 'Akbar birbal', imageUrl: 'https://drive.google.com/thumbnail?id=fake-e0068', rackNumber: 'A-3' },
    { bookNo: 'E0071', bookName: 'Jungle tales', imageUrl: '', rackNumber: '' }
  ];
  const reservedThread = {
    bookNo: 'E0068', bookName: 'Akbar birbal', customerName: 'Sonali',
    startEvent: 'RESERVED', startAt: '23/12/2026 11:10:50', endEvent: '', endAt: '', heldDays: null
  };

  beforeEach(() => {
    app = loadIndexHtmlScript();
    app.run(`allBooks = ${JSON.stringify(books)}`);
  });

  it('shows the cover image in a history row when the book has one', () => {
    app.run('adminMode = true');
    const html = app.renderReservationRow_(reservedThread);
    expect(html).toContain('class="activity-thumb"');
    expect(html).toContain('https://drive.google.com/thumbnail?id=fake-e0068');
  });

  it('falls back to a placeholder when the book has no cover, or is not in the list', () => {
    app.run('adminMode = true');
    const noCover = app.renderReservationRow_({ ...reservedThread, bookNo: 'E0071' });
    const unknown = app.renderReservationRow_({ ...reservedThread, bookNo: 'E9999' });
    [noCover, unknown].forEach(html => {
      expect(html).toContain('activity-thumb-placeholder');
      expect(html).not.toContain('<img');
    });
  });

  it('shows the rack number next to the book number for an admin', () => {
    app.run('adminMode = true');
    expect(app.renderReservationRow_(reservedThread)).toContain('Rack A-3');
  });

  it('never shows a rack number when not in admin mode, even if the data has one', () => {
    app.run('adminMode = false');
    expect(app.renderReservationRow_(reservedThread)).not.toContain('Rack');
  });

  it('omits the rack chip for a book with no rack number', () => {
    app.run('adminMode = true');
    expect(app.renderReservationRow_({ ...reservedThread, bookNo: 'E0071' })).not.toContain('activity-rack');
  });

  it('covers the other three row types too (loan, active-reserved, active-issued)', () => {
    app.run('adminMode = true');
    const loan = app.renderLoanRow_({ ...reservedThread, startEvent: 'ISSUED', endEvent: '' });
    const activeReserved = app.renderActiveReservedRow_({ ...books[0], reservedBy: 'Sonali', reservedAt: '23/12/2026 11:10:50' });
    const activeIssued = app.renderActiveIssuedRow_({ ...books[0], issuedTo: 'Sonali', issuedAt: '23/12/2026', dueDate: '07/01/2027' });
    [loan, activeReserved, activeIssued].forEach(html => {
      expect(html).toContain('fake-e0068');
      expect(html).toContain('Rack A-3');
    });
  });

  it('HTML-escapes the rack number', () => {
    app.run('adminMode = true');
    app.run(`allBooks = [{ bookNo: 'E0068', bookName: 'x', imageUrl: '', rackNumber: '<script>alert(1)</script>' }]`);
    const html = app.renderReservationRow_(reservedThread);
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;script&gt;');
  });
});

describe('Book card / detail — rack number is admin-only', () => {
  const book = { bookNo: 'E0068', bookName: 'Akbar birbal', author: 'x', category: 'y', language: 'english', ageGroup: '3-5', status: 'Available', imageUrl: '', rackNumber: 'A-3', hidden: false };

  it('card hover shows the rack for admins', () => {
    const app = loadIndexHtmlScript();
    app.run('adminMode = true');
    expect(app.bookCardHtml(book)).toContain('Rack A-3');
  });

  it('card hover hides the rack for everyone else', () => {
    const app = loadIndexHtmlScript();
    app.run('adminMode = false');
    expect(app.bookCardHtml(book)).not.toContain('Rack');
  });

  it('a rack change triggers a repaint on silent refresh', () => {
    const app = loadIndexHtmlScript();
    expect(app.booksDiffer_([book], [{ ...book, rackNumber: 'B-1' }])).toBe(true);
  });
});

describe('Activity search highlighting', () => {
  const thread = { bookNo: 'E0868', bookName: 'Brave Bitsy and the bear', customerName: 'Manisha Malani',
    startEvent: 'RESERVED', startAt: '24/12/2026 08:59:02', endEvent: '', endAt: '', heldDays: null };

  it('wraps matches in the title and customer name, case-insensitively', () => {
    const app = loadIndexHtmlScript();
    app.run("activityHighlight_ = 'br'");
    const html = app.renderReservationRow_(thread);
    expect(html).toContain('<mark class="search-hit">Br</mark>ave');
    const byCustomer = app.run("activityHighlight_ = 'mani'; 0") === 0 && app.renderReservationRow_(thread);
    expect(byCustomer).toContain('<mark class="search-hit">Mani</mark>sha');
  });

  it('adds no marks when the search is empty', () => {
    const app = loadIndexHtmlScript();
    expect(app.renderReservationRow_(thread)).not.toContain('<mark');
  });

  it('escapes HTML even when highlighting', () => {
    const app = loadIndexHtmlScript();
    app.run("activityHighlight_ = 'b'");
    expect(app.highlightHtml_('<b>bold</b>')).toBe('&lt;<mark class="search-hit">b</mark>&gt;<mark class="search-hit">b</mark>old&lt;/<mark class="search-hit">b</mark>&gt;');
  });
});
