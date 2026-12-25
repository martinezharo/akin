import { httpRouter } from "convex/server";
import { authComponent, createAuth } from "./auth";
import { accountsEndpoint } from "./panel";

const http = httpRouter();
authComponent.registerRoutes(http, createAuth);
http.route({ path: "/panel/accounts", method: "GET", handler: accountsEndpoint });

export default http;
