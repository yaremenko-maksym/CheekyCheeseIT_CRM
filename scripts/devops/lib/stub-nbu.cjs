// Preload (node --require) for a stand that must not call the National Bank of Ukraine: bombadil-nightly.yml.
// Every date gets the same rates; the real NBU has none for a far future date. Other hosts are not touched.
// Shape: the `statdirectory` source, the first in apps/api/src/finance/nbu-rate-sources.ts.
// Tests: scripts/devops/tests/test-run-bombadil.sh
const realFetch = globalThis.fetch

globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input)
  if (url.hostname !== 'bank.gov.ua') return realFetch(input, init)
  const exchangedate = url.searchParams.get('date').replace(/^(\d{4})(\d\d)(\d\d)$/, '$3.$2.$1')
  return Response.json([
    { cc: 'USD', rate: 44.5, exchangedate },
    { cc: 'EUR', rate: 51.5, exchangedate },
  ])
}
