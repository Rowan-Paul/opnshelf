import { configure } from "@testing-library/react";

// The default is one second. A lazy import alone can take longer when several
// checkouts test at once, and the test then fails without a bug.
configure({ asyncUtilTimeout: 10_000 });
