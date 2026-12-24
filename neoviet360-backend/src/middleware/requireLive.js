const asyncHandler = require("../utils/asyncHandler");
const { httpError } = require("../utils/httpError");
const { shouldUseDemoFallback } = require("../utils/dbHealth");

/** For routes that only make sense with the database: a demo session keeps such data in the browser. */
module.exports = asyncHandler(async (req, res, next) => {
  if (await shouldUseDemoFallback(req)) throw httpError(503, "Cơ sở dữ liệu tạm thời không khả dụng, chưa có gì thay đổi. Vui lòng thử lại sau.");
  next();
});
