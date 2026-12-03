import { __esmMin } from "./rolldown-runtime-BRchNfCz.js";

// dist/domain/urlComponents.js
var urlDeclaresQueryOrFragment;
function init_urlComponents() {
	return (init_urlComponents = __esmMin((() => {
		urlDeclaresQueryOrFragment = (url) => url.href.includes("?") || url.href.includes("#");
	})))();
}

export { init_urlComponents, urlDeclaresQueryOrFragment };