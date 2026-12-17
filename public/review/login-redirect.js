/* One account (plan 043): sign in at /signin. Only a "choose your password" link (#set=) stays on this page. */if(!/^#set=/.test(location.hash))location.replace("/signin?next=/review/")
