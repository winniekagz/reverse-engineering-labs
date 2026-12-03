import { t as __esmMin } from "./rolldown-runtime-BYLsi1D2.js";

// dist/domain/result.js
var ok, err;
function init_result() {
	return (init_result = __esmMin((() => {
		ok = (value) => ({
			ok: true,
			value
		});
		err = (error) => ({
			ok: false,
			error
		});
	})))();
}

export { init_result as n, ok as r, err as t };