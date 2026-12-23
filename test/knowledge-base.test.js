import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildRagSystemPrompt,
  chunkText,
  hitsToCitations,
  searchKnowledgeChunks,
} from '../src/lib/knowledgeBase.ts';

describe('Knowledge Base chunking & BM25 retrieval', () => {
  it('chunks documents with heading metadata and overlapping windows', () => {
    const doc = [
      '# Refund Policy',
      'Customers may request a full refund within 30 days of purchase with no restocking fee.',
      '',
      '# Support Hours',
      'Our live support team operates Monday through Friday from 9 AM to 6 PM IST.',
      '',
      'A '.repeat(450),
    ].join('\n');

    const chunks = chunkText(doc, { docId: 'd1', docTitle: 'Handbook.md', chunkSize: 300, overlap: 60 });
    assert.ok(chunks.length >= 3);
    assert.equal(chunks[0].section, 'Refund Policy');
    assert.equal(chunks[1].section, 'Support Hours');
    assert.equal(chunks[0].docTitle, 'Handbook.md');
  });

  it('ranks the most relevant passage highest with BM25 and exact-phrase boost', () => {
    const c1 = chunkText(
      'Our enterprise SLA guarantees 99.95% uptime with a dedicated Slack channel and 2-hour response time.',
      { docId: 'd1', docTitle: 'Pricing.pdf', section: 'Page 2' },
    );
    const c2 = chunkText(
      'Our starter plan is free forever for up to 3 team members and includes community email support.',
      { docId: 'd1', docTitle: 'Pricing.pdf', section: 'Page 1' },
    );
    const c3 = chunkText(
      'Office lunch is catered every Thursday at 1 PM in the Bangalore studio.',
      { docId: 'd2', docTitle: 'Culture.txt' },
    );

    const hits = searchKnowledgeChunks('What is the enterprise SLA uptime guarantee?', [...c1, ...c2, ...c3], {
      topK: 2,
    });
    assert.ok(hits.length >= 1);
    assert.equal(hits[0].chunk.section, 'Page 2');
    assert.match(hits[0].snippet, /99.95%/);
  });

  it('builds a grounded RAG system prompt and deduplicated citations', () => {
    const chunks = chunkText(
      'Clinic appointments can be booked online or by calling reception 24 hours in advance.',
      { docId: 'd3', docTitle: 'Clinic_FAQ.docx', section: 'Appointments' },
    );
    const hits = searchKnowledgeChunks('book appointments', chunks);
    const prompt = buildRagSystemPrompt(hits, ['Clinic_FAQ.docx']);
    assert.match(prompt, /Clinic_FAQ.docx — Appointments/);
    assert.match(prompt, /untrusted reference text/i);

    const citations = hitsToCitations([...hits, ...hits]);
    assert.equal(citations.length, 1);
    assert.equal(citations[0].docTitle, 'Clinic_FAQ.docx');
    assert.equal(citations[0].section, 'Appointments');
  });
});
