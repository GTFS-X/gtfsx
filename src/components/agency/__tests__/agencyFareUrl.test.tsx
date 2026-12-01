// @vitest-environment jsdom
// agency.txt's optional `agency_fare_url` in the Agency panel: it is shown,
// editable and clearable, and clearing it removes the value so the exporter
// drops the column once no agency has one. Also covers import → edit → export.
import '../../../test-utils/dom';
import { beforeEach, describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import JSZip from 'jszip';
import { resetStore, store } from '../../../test-utils/store';
import { AgencyEditor } from '../AgencyEditor';
import { fareUrlPatch } from '../agencyHelpers';
import { exportGtfsZip } from '../../../services/gtfsExport';
import { importGtfsZip } from '../../../services/gtfsParse';
import type { Agency } from '../../../types/gtfs';

const svt = (extra: Partial<Agency> = {}): Agency => ({
  agency_id: 'SVT',
  agency_name: 'Sunny Valley Transit',
  agency_url: 'https://svt.test',
  agency_timezone: 'America/Denver',
  ...extra,
});

async function exportedAgencyTxt(): Promise<{ text: string; bytes: Uint8Array }> {
  const blob = await exportGtfsZip();
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const text = await (await new JSZip().loadAsync(bytes)).file('agency.txt')!.async('string');
  return { text, bytes };
}

const header = (csv: string) => csv.split(/\r?\n/)[0].split(',');

describe('fareUrlPatch', () => {
  it('keeps a value and clears a blank one to undefined', () => {
    expect(fareUrlPatch('https://svt.test/fares')).toEqual({ agency_fare_url: 'https://svt.test/fares' });
    expect(fareUrlPatch('  https://svt.test/fares ')).toEqual({ agency_fare_url: 'https://svt.test/fares' });
    expect(fareUrlPatch('')).toEqual({ agency_fare_url: undefined });
    expect(fareUrlPatch('   ')).toEqual({ agency_fare_url: undefined });
  });
});

describe('Agency panel Fare URL field', () => {
  beforeEach(() => resetStore({ agencies: [svt({ agency_fare_url: 'https://svt.test/buy' })] }));

  it('shows the stored value and the helper text', () => {
    render(<AgencyEditor />);
    expect(screen.getByTestId('field-fare-url')).toHaveValue('https://svt.test/buy');
    expect(screen.getByLabelText('Fare URL')).toBeInTheDocument();
    expect(
      screen.getByText(/Optional\. A page where riders can buy fares online\. Leave blank if fares aren.t sold online\./),
    ).toBeInTheDocument();
  });

  it('edits the value', async () => {
    render(<AgencyEditor />);
    const input = screen.getByTestId('field-fare-url');
    await userEvent.clear(input);
    await userEvent.type(input, 'https://svt.test/fares');
    expect(store().agencies[0].agency_fare_url).toBe('https://svt.test/fares');
  });

  it('clearing the field removes the value', async () => {
    render(<AgencyEditor />);
    await userEvent.clear(screen.getByTestId('field-fare-url'));
    expect(store().agencies[0].agency_fare_url).toBeUndefined();
  });
});

describe('agency_fare_url export', () => {
  beforeEach(() => resetStore({ agencies: [svt()] }));

  it('omits the column when no agency has a fare URL', async () => {
    const { text } = await exportedAgencyTxt();
    expect(header(text)).not.toContain('agency_fare_url');
  });

  it('writes the column when one agency of two has a value (blank cell for the other)', async () => {
    store().setAgencies([svt(), svt({ agency_id: 'MVX', agency_name: 'Mountain View', agency_fare_url: 'https://mvx.test/fares' })]);
    const { text } = await exportedAgencyTxt();
    expect(header(text)).toContain('agency_fare_url');
    expect(text).toContain('https://mvx.test/fares');
  });
});

describe('import → edit → export round trip', () => {
  async function importFeed(agencyTxt: string) {
    const zip = new JSZip();
    zip.file('agency.txt', agencyTxt);
    const bytes = await zip.generateAsync({ type: 'uint8array' });
    return importGtfsZip(bytes as unknown as File);
  }

  it('an imported fare URL is kept, can be edited, and re-exports', async () => {
    const feed = await importFeed(
      'agency_id,agency_name,agency_url,agency_timezone,agency_fare_url\n'
      + 'SVT,Sunny Valley Transit,https://svt.test,America/Denver,https://svt.test/old\n',
    );
    expect(feed.agencies[0].agency_fare_url).toBe('https://svt.test/old');

    store().setAgencies(feed.agencies);
    render(<AgencyEditor />);
    const input = screen.getByTestId('field-fare-url');
    expect(input).toHaveValue('https://svt.test/old');
    await userEvent.clear(input);
    await userEvent.type(input, 'https://svt.test/new');

    const { text, bytes } = await exportedAgencyTxt();
    expect(text).toContain('https://svt.test/new');
    expect(text).not.toContain('https://svt.test/old');
    const reimported = await importGtfsZip(bytes as unknown as File);
    expect(reimported.agencies[0].agency_fare_url).toBe('https://svt.test/new');
  });

  it('clearing an imported fare URL drops the column on export', async () => {
    const feed = await importFeed(
      'agency_id,agency_name,agency_url,agency_timezone,agency_fare_url\n'
      + 'SVT,Sunny Valley Transit,https://svt.test,America/Denver,https://svt.test/old\n',
    );
    store().setAgencies(feed.agencies);
    render(<AgencyEditor />);
    await userEvent.clear(screen.getByTestId('field-fare-url'));

    const { text } = await exportedAgencyTxt();
    expect(header(text)).not.toContain('agency_fare_url');
    expect(text).not.toContain('https://svt.test/old');
  });

  it('an imported all-blank fare URL column is not re-exported', async () => {
    const feed = await importFeed(
      'agency_id,agency_name,agency_url,agency_timezone,agency_fare_url\n'
      + 'SVT,Sunny Valley Transit,https://svt.test,America/Denver,\n',
    );
    expect(feed.agencies[0].agency_fare_url).toBeUndefined();
    store().setAgencies(feed.agencies);
    const { text } = await exportedAgencyTxt();
    expect(header(text)).not.toContain('agency_fare_url');
  });
});
