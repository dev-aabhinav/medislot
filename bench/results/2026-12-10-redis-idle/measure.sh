#!/bin/bash
# usage: measure.sh label seconds  (worker must be running)
c(){ docker compose -f /home/user/medislot/docker-compose.yml exec -T redis redis-cli INFO stats | grep total_commands_processed | tr -dc 0-9; }
sleep 20; a=$(c); sleep $2; b=$(c); echo "$1: $((b-a-1)) commands in $2 s"
docker compose -f /home/user/medislot/docker-compose.yml exec -T redis redis-cli INFO commandstats | sort -t= -k2 -n -r | head -12
