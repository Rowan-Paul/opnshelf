const { test } = require('node:test');
const assert = require('node:assert/strict');
const { backfillCatalogueColors } = require('./backfill-catalogue-colors.cjs');

test('backfills both catalogues, advances past failed posters, and preserves concurrent hydration', async () => {
  const nullFilter = { equals: 'AnyNull' };
  const extracted = [];
  const updates = [];
  const prisma = {};
  for (const [model, id] of [['movie', 'movieId'], ['show', 'showId']]) {
    let page = 0;
    prisma[model] = {
      async findMany(args) {
        assert.equal(args.where.colors, nullFilter);
        assert.deepEqual(args.where.posterPath, { not: null });
        assert.equal(args.take, 100);
        if (page++ === 0) return [{ [id]: '1', posterPath: '/ok.jpg' }, { [id]: '2', posterPath: '/failed.jpg' }];
        assert.deepEqual(args.where[id], { gt: '2' });
        return [];
      },
      async updateMany(args) {
        assert.deepEqual(args.where, { [id]: '1', colors: nullFilter, posterPath: '/ok.jpg' });
        assert.deepEqual(args.data.colors, { primary: '#123456' });
        updates.push(model);
        return { count: model === 'movie' ? 1 : 0 };
      },
    };
  }
  const result = await backfillCatalogueColors(prisma, {
    async extractColorsFromPoster(poster) {
      extracted.push(poster);
      return poster === '/ok.jpg' ? { primary: '#123456' } : null;
    },
  }, nullFilter);
  assert.deepEqual(updates, ['movie', 'show']);
  assert.equal(extracted.length, 4);
  assert.deepEqual(result, { updated: 1, failed: 2 });
});

test('--all recalculates stored palettes and keeps them when the download fails or another writer got there first', async () => {
  const nullFilter = { equals: 'AnyNull' };
  const old = { primary: '#000000' };
  const wheres = [];
  let page = 0;
  const prisma = {
    movie: {
      async findMany(args) {
        assert.equal('colors' in args.where, false);
        return page++ ? [] : [
          { movieId: '1', posterPath: '/ok.jpg', colors: old },
          { movieId: '2', posterPath: '/failed.jpg', colors: old },
          { movieId: '3', posterPath: '/ok.jpg', colors: null },
        ];
      },
      async updateMany(args) {
        wheres.push(args.where);
        return { count: 1 };
      },
    },
    show: { async findMany() { return []; } },
  };
  const result = await backfillCatalogueColors(prisma, {
    async extractColorsFromPoster(poster) {
      return poster === '/ok.jpg' ? { primary: '#123456' } : null;
    },
  }, nullFilter, true);
  assert.deepEqual(wheres, [
    { movieId: '1', colors: { equals: old }, posterPath: '/ok.jpg' },
    { movieId: '3', colors: nullFilter, posterPath: '/ok.jpg' },
  ]);
  assert.deepEqual(result, { updated: 2, failed: 1 });
});
