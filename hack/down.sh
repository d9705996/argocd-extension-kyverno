#!/usr/bin/env bash
# Delete the local minikube profile (only this one).
source "$(dirname "$0")/common.sh"
minikube delete -p "$PROFILE"
