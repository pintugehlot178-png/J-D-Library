process.env.PORT = 3030;
process.env.NODE_ENV = 'test';
const appInstance = require('../server'); // Start the Express application on port 3030

const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const fs = require('fs');
const { run } = require('../database');

const BASE_URL = 'http://localhost:3030/api';

test('Integration Test Suite - Library Management System', async (t) => {
  // Wait a short moment for server to bind to port 3030
  await new Promise((resolve) => setTimeout(resolve, 2000));

  // Reset database tables to ensure test isolation
  await run('PRAGMA foreign_keys = OFF;');
  await run('DELETE FROM transactions;');
  await run('DELETE FROM students;');
  await run('DELETE FROM books;');
  await run('DELETE FROM journals;');
  await run('DELETE FROM journal_templates;');
  await run('DELETE FROM academic_years;');
  await run('PRAGMA foreign_keys = ON;');

  // Seed active academic year for testing
  await run("INSERT INTO academic_years (name, status) VALUES ('2026–2027', 'active')");

  let activeYearId = null;
  let studentId = null;

  await t.test('1. Setup Academic Year', async () => {
    const res = await fetch(`${BASE_URL}/academic-years`);
    const years = await res.json();
    assert.ok(years.length > 0, 'Should have seeded academic years');
    
    const active = years.find(y => y.status === 'active');
    assert.ok(active, 'Should have an active academic year');
    activeYearId = active.id;
  });

  await t.test('2. Register Student with Mobile Constraint', async () => {
    // 2.1 Register valid student
    const res = await fetch(`${BASE_URL}/students`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Test Student',
        enrollment_no: 'TEST-ST-001',
        course: 'B.Sc. Nursing',
        division: 'Division A',
        mobile: '1234567890',
        academic_year_id: activeYearId,
        status: 'Active'
      })
    });
    assert.equal(res.status, 201, 'Valid student registration should return 201');
    const data = await res.json();
    studentId = data.id;

    // 2.2 Attempt registration with invalid mobile
    const resFail = await fetch(`${BASE_URL}/students`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Fail Student',
        enrollment_no: 'TEST-ST-002',
        course: 'B.Sc. Nursing',
        division: 'Division A',
        mobile: '12345', // Invalid length
        academic_year_id: activeYearId,
        status: 'Active'
      })
    });
    assert.equal(resFail.status, 400, 'Invalid student mobile length should return 400');
  });

  await t.test('3. Book Cataloging Accession Constraint', async () => {
    // Add unique books
    const bookList = [
      { accession_no: 'TEST-BK-001', title: 'Test Book 1', authors: 'Author 1', edition: '1st', publisher: 'Pub', publishing_year: 2020, specialty: 'Medical-Surgical', rack_no: 'R1', shelf_no: 'S1' },
      { accession_no: 'TEST-BK-002', title: 'Test Book 2', authors: 'Author 2', edition: '1st', publisher: 'Pub', publishing_year: 2020, specialty: 'Medical-Surgical', rack_no: 'R1', shelf_no: 'S1' },
      { accession_no: 'TEST-BK-003', title: 'Test Book 3', authors: 'Author 3', edition: '1st', publisher: 'Pub', publishing_year: 2020, specialty: 'Medical-Surgical', rack_no: 'R1', shelf_no: 'S1' },
      { accession_no: 'TEST-BK-004', title: 'Test Book 4', authors: 'Author 4', edition: '1st', publisher: 'Pub', publishing_year: 2020, specialty: 'Medical-Surgical', rack_no: 'R1', shelf_no: 'S1' }
    ];

    for (const bk of bookList) {
      const res = await fetch(`${BASE_URL}/books`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(bk)
      });
      assert.equal(res.status, 201, `Book ${bk.accession_no} should be registered`);
    }

    // Attempt duplicate accession number
    const resDup = await fetch(`${BASE_URL}/books`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accession_no: 'TEST-BK-001', title: 'Dup Book', authors: 'Author', edition: '1st', publisher: 'Pub', publishing_year: 2020, specialty: 'Medical-Surgical', rack_no: 'R1', shelf_no: 'S1' })
    });
    assert.equal(resDup.status, 400, 'Duplicate Accession Number should return 400 error');
  });

  await t.test('4. Issue Books (Rule 1: Max 3 Books)', async () => {
    // 4.1 Issue book 1, 2, 3
    for (const acc of ['TEST-BK-001', 'TEST-BK-002', 'TEST-BK-003']) {
      const res = await fetch(`${BASE_URL}/transactions/issue`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ student_id: studentId, accession_no: acc })
      });
      assert.equal(res.status, 200, `Issuing ${acc} should succeed`);
    }

    // 4.2 Attempt to issue 4th book (TEST-BK-004) - should block
    const resBlocked = await fetch(`${BASE_URL}/transactions/issue`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ student_id: studentId, accession_no: 'TEST-BK-004' })
    });
    assert.equal(resBlocked.status, 400, 'Issuing 4th book should return 400');
    const data = await resBlocked.json();
    assert.match(data.error, /Maximum borrowing limit of 3 books reached/, 'Should return maximum limit message');
  });

  await t.test('5. Renewal Limit (Rule 2: Max 3 Renewals)', async () => {
    // Get active transaction ID for book 1
    const resProfile = await fetch(`${BASE_URL}/students/${studentId}`);
    const profile = await resProfile.json();
    const loan = profile.activeLoans.find(l => l.accession_no === 'TEST-BK-001');
    assert.ok(loan, 'Should find active loan for TEST-BK-001');

    // Attempt renewal 3 times
    for (let cycle = 1; cycle <= 3; cycle++) {
      const resRenew = await fetch(`${BASE_URL}/transactions/renew`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ transaction_id: loan.id })
      });
      assert.equal(resRenew.status, 200, `Renewal cycle ${cycle} should succeed`);
    }

    // 4th renewal attempt should block
    const resRenewBlocked = await fetch(`${BASE_URL}/transactions/renew`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ transaction_id: loan.id })
    });
    assert.equal(resRenewBlocked.status, 400, '4th renewal cycle should be blocked');
    const data = await resRenewBlocked.json();
    assert.match(data.error, /Maximum 3 renewal cycles reached/, 'Should return renewal limit message');
  });

  await t.test('6. Return & Penalty Calculation (Rule 3: ₹10/Day Overdue)', async () => {
    // Return book 2 directly without overdue (issue and return today)
    const resRetClean = await fetch(`${BASE_URL}/transactions/return`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accession_no: 'TEST-BK-002' })
    });
    assert.equal(resRetClean.status, 200, 'Returning a non-overdue book should succeed');
    const cleanData = await resRetClean.json();
    assert.equal(cleanData.overdue_days, 0);
    assert.equal(cleanData.fine_amount, 0);

    // Let's create an overdue transaction manually via database helper for TEST-BK-004
    // Issue it first (student is now down to 2 active loans, so they can borrow TEST-BK-004)
    const resIssue4 = await fetch(`${BASE_URL}/transactions/issue`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ student_id: studentId, accession_no: 'TEST-BK-004' })
    });
    assert.equal(resIssue4.status, 200, 'Should issue book 4 now that quota has opened');

    // Update active transaction in SQLite directly to set due_date 5 days in the past
    const sqlite3 = require('sqlite3').verbose();
    const dbFile = process.env.NODE_ENV === 'test' ? 'library_test.db' : 'library.db';
    const dbPath = path.join(__dirname, '../' + dbFile);
    const db = new sqlite3.Database(dbPath);
    
    const pad = (n) => String(n).padStart(2, '0');
    const format = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    
    const overdueDate = new Date();
    overdueDate.setHours(0, 0, 0, 0);
    overdueDate.setDate(overdueDate.getDate() - 5);
    const overdueDateStr = format(overdueDate);
    // Account for Sat/Sun carry-forward to Monday when calculating expected overdue days
    const adjustedDue = new Date(overdueDate.getTime());
    if (adjustedDue.getDay() === 6) adjustedDue.setDate(adjustedDue.getDate() + 2);
    else if (adjustedDue.getDay() === 0) adjustedDue.setDate(adjustedDue.getDate() + 1);
    const todayMidnight = new Date();
    todayMidnight.setHours(0, 0, 0, 0);
    const expectedOverdueDays = Math.max(0, Math.round((todayMidnight.getTime() - adjustedDue.getTime()) / (1000 * 60 * 60 * 24)));
    const expectedFine = expectedOverdueDays * 10;

    await new Promise((resolve, reject) => {
      db.run(
        "UPDATE transactions SET due_date = ? WHERE book_id = (SELECT id FROM books WHERE accession_no = 'TEST-BK-004') AND return_date IS NULL",
        [overdueDateStr],
        (err) => {
          if (err) reject(err);
          else resolve();
        }
      );
    });
    db.close();

    // Now return TEST-BK-004 and verify expected fine (₹10/day after weekend carry-forward)
    const resRetOverdue = await fetch(`${BASE_URL}/transactions/return`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accession_no: 'TEST-BK-004', action: 'Paid', notes: 'Collected late fee' })
    });
    assert.equal(resRetOverdue.status, 200);
    const overdueData = await resRetOverdue.json();
    assert.equal(overdueData.overdue_days, expectedOverdueDays, `Should be ${expectedOverdueDays} days overdue`);
    assert.equal(overdueData.fine_amount, expectedFine, `Fine should be ₹${expectedFine}`);
    assert.equal(overdueData.fine_status, 'Paid', 'Fine status should be Paid');
  });

  await t.test('7. One-Click SQLite Backup', async () => {
    const resBackup = await fetch(`${BASE_URL}/backup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({})
    });
    assert.equal(resBackup.status, 200, 'Backup endpoint should return 200');
    const backupData = await resBackup.json();
    assert.ok(fs.existsSync(backupData.path), 'Backup database file should physically exist');
  });

  await t.test('8. Secure Login & Session Authentication', async () => {
    // 1. Invalid credentials should fail
    const resBad = await fetch(`${BASE_URL}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: 'wronguser', password: 'badpassword' })
    });
    assert.equal(resBad.status, 401, 'Invalid login should return 401');

    // 2. Valid login should succeed and return token
    const resGood = await fetch(`${BASE_URL}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: 'admin', password: 'admin' })
    });
    assert.equal(resGood.status, 200, 'Valid login should return 200');
    const goodData = await resGood.json();
    assert.equal(goodData.success, true, 'Login should succeed');
    assert.ok(goodData.token, 'Session token should be returned');

    // 3. Verify status with valid token
    const resStatus = await fetch(`${BASE_URL}/auth/status`, {
      headers: { 'Authorization': `Bearer ${goodData.token}` }
    });
    assert.equal(resStatus.status, 200, 'Auth status endpoint should return 200');
    const statusData = await resStatus.json();
    assert.equal(statusData.authenticated, true, 'User should be authenticated');

    // 4. Verify unauthenticated status
    const resUnauth = await fetch(`${BASE_URL}/auth/status`);
    const unauthData = await resUnauth.json();
    assert.equal(unauthData.authenticated, false, 'Should report unauthenticated without token');
  });

  await t.test('9. Journals Frequencies & Master Templates Auto-Fill', async () => {
    // 1. Add a master journal template with Half-yearly frequency
    const resTpl = await fetch(`${BASE_URL}/journal-templates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Indian Journal of Continuing Nursing Education',
        issn: '2230-7354',
        publisher: 'Medknow Publications',
        default_frequency: 'Half-yearly',
        default_rack_no: 'Rack J3',
        default_shelf_no: 'Shelf A'
      })
    });
    assert.equal(resTpl.status, 201, 'Should create master journal template');
    const tpl = await resTpl.json();
    assert.equal(tpl.issn, '2230-7354');
    assert.equal(tpl.default_frequency, 'Half-yearly');

    // 2. Duplicate template (case-insensitive) should return 409
    const resDup = await fetch(`${BASE_URL}/journal-templates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'indian journal of continuing nursing education',
        issn: '2230-7354',
        publisher: 'Medknow Publications',
        default_frequency: 'Half-yearly'
      })
    });
    assert.equal(resDup.status, 409, 'Duplicate journal template should return 409');

    // 3. Create journal subscriptions with Half-yearly and Yearly frequencies
    const resHalf = await fetch(`${BASE_URL}/journals`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Indian Journal of Continuing Nursing Education',
        issn: '2230-7354',
        publisher: 'Medknow Publications',
        frequency: 'Half-yearly',
        volume_issue: 'Vol 27, Issue 1',
        subscription_period: 'Jan 2026 - Jun 2026',
        rack_no: 'Rack J3',
        shelf_no: 'Shelf A',
        status: 'Available'
      })
    });
    assert.equal(resHalf.status, 201, 'Half-yearly journal should be saved');

    const resYearly = await fetch(`${BASE_URL}/journals`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Annual Review of Nursing Research',
        issn: '0739-6686',
        publisher: 'Springer Publishing',
        frequency: 'Yearly',
        volume_issue: 'Vol 44',
        subscription_period: '2026',
        rack_no: 'Rack J4',
        shelf_no: 'Shelf B',
        status: 'Available'
      })
    });
    assert.equal(resYearly.status, 201, 'Yearly journal should be saved');

    // 4. Verify auto-sync added Yearly journal to templates dropdown list
    const resList = await fetch(`${BASE_URL}/journal-templates`);
    assert.equal(resList.status, 200);
    const list = await resList.json();
    assert.ok(list.some(t => t.name === 'Indian Journal of Continuing Nursing Education'), 'Should include manually added template');
    assert.ok(list.some(t => t.name === 'Annual Review of Nursing Research'), 'Should auto-sync newly created journal subscription');

    // 5. Reject invalid frequency
    const resBadFreq = await fetch(`${BASE_URL}/journals`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Bad Freq Journal',
        issn: '0000-0000',
        publisher: 'Test Pub',
        frequency: 'Daily',
        volume_issue: 'Vol 1',
        subscription_period: '2026',
        rack_no: 'R1',
        shelf_no: 'S1'
      })
    });
    assert.equal(resBadFreq.status, 400, 'Invalid frequency should return 400');
  });

  await t.test('10. Weekend Carry-Forward for Due Dates & Fines (Sat/Sun -> Monday)', async () => {
    const sqlite3 = require('sqlite3').verbose();
    const dbFile = process.env.NODE_ENV === 'test' ? 'library_test.db' : 'library.db';
    const dbPath = path.join(__dirname, '../' + dbFile);

    const setDueDate = (acc, dateStr) => new Promise((resolve, reject) => {
      const db = new sqlite3.Database(dbPath);
      db.run(
        'UPDATE transactions SET due_date = ? WHERE book_id = (SELECT id FROM books WHERE accession_no = ?) AND return_date IS NULL',
        [dateStr, acc],
        (err) => {
          db.close();
          if (err) reject(err);
          else resolve();
        }
      );
    });

    // Issue TEST-BK-002 and verify stored due_date never falls on Sat or Sun
    const resIssue = await fetch(`${BASE_URL}/transactions/issue`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ student_id: studentId, accession_no: 'TEST-BK-002' })
    });
    assert.equal(resIssue.status, 200);
    const issueData = await resIssue.json();
    const issuedDay = new Date(issueData.due_date + 'T00:00:00').getDay();
    assert.ok(issuedDay !== 0 && issuedDay !== 6, `Issued due date (${issueData.due_date}) should not fall on Sat/Sun`);

    // Case A: Existing Saturday due date (2026-12-26) returned on Monday (2026-12-28) -> 0 fine
    await setDueDate('TEST-BK-002', '2026-12-26');
    const resSatToMon = await fetch(`${BASE_URL}/transactions/return`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accession_no: 'TEST-BK-002', return_date: '2026-12-28' })
    });
    const satData = await resSatToMon.json();
    assert.equal(satData.overdue_days, 0, 'Saturday due date returned on Monday should have 0 overdue days');
    assert.equal(satData.fine_amount, 0, 'Saturday due date returned on Monday should have ₹0 fine');

    // Case B: Existing Sunday due date (2026-12-27) returned on Monday (2026-12-28) -> 0 fine
    await fetch(`${BASE_URL}/transactions/issue`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ student_id: studentId, accession_no: 'TEST-BK-002' })
    });
    await setDueDate('TEST-BK-002', '2026-12-27');
    const resSunToMon = await fetch(`${BASE_URL}/transactions/return`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accession_no: 'TEST-BK-002', return_date: '2026-12-28' })
    });
    const sunData = await resSunToMon.json();
    assert.equal(sunData.overdue_days, 0, 'Sunday due date returned on Monday should have 0 overdue days');
    assert.equal(sunData.fine_amount, 0, 'Sunday due date returned on Monday should have ₹0 fine');

    // Case C: Existing Saturday due date (2026-12-26) returned on Tuesday (2026-12-29) -> 1 day (₹10)
    await fetch(`${BASE_URL}/transactions/issue`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ student_id: studentId, accession_no: 'TEST-BK-002' })
    });
    await setDueDate('TEST-BK-002', '2026-12-26');
    const resSatToTue = await fetch(`${BASE_URL}/transactions/return`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accession_no: 'TEST-BK-002', return_date: '2026-12-29' })
    });
    const tueData = await resSatToTue.json();
    assert.equal(tueData.overdue_days, 1, 'Saturday due date returned on Tuesday should be 1 day overdue');
    assert.equal(tueData.fine_amount, 10, 'Saturday due date returned on Tuesday should incur ₹10 fine');

    // Case D: Renew due date should also never fall on Sat or Sun
    const resIssueRenew = await fetch(`${BASE_URL}/transactions/issue`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ student_id: studentId, accession_no: 'TEST-BK-002' })
    });
    assert.equal(resIssueRenew.status, 200);
    const resProf = await fetch(`${BASE_URL}/students/${studentId}`);
    const prof = await resProf.json();
    const loan2 = prof.activeLoans.find(l => l.accession_no === 'TEST-BK-002');
    const resRenew = await fetch(`${BASE_URL}/transactions/renew`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ transaction_id: loan2.id })
    });
    assert.equal(resRenew.status, 200);
    const renewData = await resRenew.json();
    const renewedDay = new Date(renewData.new_due_date + 'T00:00:00').getDay();
    assert.ok(renewedDay !== 0 && renewedDay !== 6, `Renewed due date (${renewData.new_due_date}) should not fall on Sat/Sun`);
  });

  // Teardown server listener so the test runner can exit cleanly
  appInstance.close();
});
